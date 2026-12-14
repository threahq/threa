import { test, expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test"
import * as fs from "fs"
import { devLogin, expectApiOk, generateTestId, setAllSidebarPreset, waitForWorkspaceProvisioned } from "./helpers"

const PROOF_DIR = process.env.SESSION_COMMANDS_PROOF_DIR
const BOT_NAME = "Desk agent"
const STARTER_INSTANCE = "starter-desk"
const MODELS = [
  { value: "sonnet", label: "Sonnet", description: "Claude", provider: "Claude" },
  { value: "opus", label: "Opus", description: "OpenCode", provider: "OpenCode" },
]
const SONNET = "Sonnet · Claude"
const OPUS = "Opus · OpenCode"
const LEVELS = ["low", "high"]
const PHONE = { width: 390, height: 844 }

interface Machine {
  workspaceId: string
  botId: string
  key: string
}

interface StartableSession {
  rootStreamId: string
  instanceId: string
  runtimeSessionId: string
  runtimeKind: string
  model?: string | null
}

async function proof(page: Page, name: string): Promise<void> {
  if (!PROOF_DIR) return
  fs.mkdirSync(PROOF_DIR, { recursive: true })
  await page.screenshot({ path: `${PROOF_DIR}/${name}`, type: "jpeg", quality: 70 })
}

async function setup(
  browser: Browser,
  prefix: string,
  options: { viewport?: { width: number; height: number }; hasTouch?: boolean } = {}
): Promise<{ context: BrowserContext; page: Page; machine: Machine }> {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  const testId = generateTestId()
  await devLogin(page, `${prefix}-${testId}@example.com`, `${prefix} ${testId}`)
  const controlPlanePort = process.env.PLAYWRIGHT_CONTROL_PLANE_PORT
  const wsRes = await page.request.post(`http://localhost:${controlPlanePort}/api/workspaces`, {
    data: { name: `Session cmds ${testId}` },
  })
  await expectApiOk(wsRes, "Workspace creation")
  const workspaceId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id
  await waitForWorkspaceProvisioned(page, workspaceId)
  await setAllSidebarPreset(page, workspaceId)

  const webClient = { "X-Threa-Client": "web" }
  const botRes = await page.request.post(`/api/v1/workspaces/${workspaceId}/bots`, {
    headers: webClient,
    data: { type: "personal", name: BOT_NAME, slug: `desk-${testId}`, traits: ["active-scratchpad"] },
  })
  await expectApiOk(botRes, "Create personal bot")
  const botId = ((await botRes.json()) as { data: { id: string } }).data.id
  const keyRes = await page.request.post(`/api/v1/workspaces/${workspaceId}/bots/${botId}/keys`, {
    headers: webClient,
    data: { name: `desk-key-${testId}`, scopes: ["bot-runtime:write", "bot-invocations:write"] },
  })
  await expectApiOk(keyRes, "Create bot key")
  const key = ((await keyRes.json()) as { data: { value: string } }).data.value
  const machine = { workspaceId, botId, key }
  await postStarter(page, machine)
  return { context, page, machine }
}

function runtimeApi(page: Page, machine: Machine) {
  const headers = { Authorization: `Bearer ${machine.key}`, "Content-Type": "application/json" }
  const base = `/api/v1/workspaces/${machine.workspaceId}`
  return {
    post: async (path: string, data: unknown, action: string) => {
      const res = await page.request.post(`${base}${path}`, { headers, data })
      await expectApiOk(res, action)
      return (await res.json()) as { data: unknown }
    },
    get: async (path: string, action: string) => {
      const res = await page.request.get(`${base}${path}`, { headers })
      await expectApiOk(res, action)
      return (await res.json()) as { data: unknown }
    },
  }
}

async function postStarter(
  page: Page,
  machine: Machine,
  start: { startModel?: string; startThinkingLevel?: string } = { startModel: "sonnet", startThinkingLevel: "low" }
): Promise<void> {
  await runtimeApi(page, machine).post(
    "/bot-runtime/presence",
    {
      runtimeKind: "t3code",
      instanceId: STARTER_INSTANCE,
      status: "available",
      acceptingInvocations: true,
      capabilities: {
        supervisorHeld: true,
        sessionStarter: true,
        sessionControlCommands: ["model", "thinking"],
        modelSuggestions: MODELS,
        thinkingLevels: LEVELS,
        ...start,
      },
    },
    "Starter presence"
  )
}

async function startable(page: Page, machine: Machine): Promise<StartableSession[]> {
  const body = await runtimeApi(page, machine).get(
    `/bot-runtime/sessions/startable?starterInstanceId=${STARTER_INSTANCE}`,
    "List startable sessions"
  )
  return body.data as StartableSession[]
}

async function waitForStartable(page: Page, machine: Machine): Promise<StartableSession> {
  let found: StartableSession[] = []
  await expect
    .poll(
      async () => {
        found = await startable(page, machine)
        return found.length
      },
      { timeout: 10_000 }
    )
    .toBe(1)
  return found[0]!
}

async function sessionPresence(
  page: Page,
  machine: Machine,
  session: StartableSession,
  current: { model: string; thinking: string }
): Promise<void> {
  await runtimeApi(page, machine).post(
    "/bot-runtime/presence",
    {
      runtimeKind: session.runtimeKind,
      instanceId: session.instanceId,
      runtimeSessionId: session.runtimeSessionId,
      status: "available",
      acceptingInvocations: true,
      capabilities: {
        runtimeSessionId: session.runtimeSessionId,
        supportsActiveScratchpad: true,
        supportsPersistentSessions: true,
        supportsSessionControlCommands: true,
        sessionControlCommands: ["model", "thinking"],
        modelSuggestions: MODELS,
        thinkingLevels: LEVELS,
        currentModel: current.model,
        currentThinkingLevel: current.thinking,
      },
    },
    "Session presence"
  )
}

async function runNextCommand(page: Page, machine: Machine, session: StartableSession): Promise<string> {
  const api = runtimeApi(page, machine)
  type Claimed = { id: string; claimToken: string; sourceRevision: number; metadata: Record<string, unknown> }
  let claimed = null as Claimed | null
  await expect
    .poll(
      async () => {
        claimed = (
          await api.post(
            "/bot-invocations/claim",
            {
              runtimeKind: session.runtimeKind,
              instanceId: session.instanceId,
              runtimeSessionId: session.runtimeSessionId,
              supportedCapabilities: ["session-control"],
            },
            "Claim command"
          )
        ).data as Claimed | null
        return claimed !== null
      },
      { timeout: 10_000, message: "No session-control invocation to claim" }
    )
    .toBe(true)
  if (!claimed) throw new Error("No session-control invocation to claim")
  const command = (claimed.metadata.command as { name?: string; args?: string } | undefined) ?? {}
  await api.post(
    `/bot-invocations/${claimed.id}/complete`,
    {
      instanceId: session.instanceId,
      claimToken: claimed.claimToken,
      sourceRevision: claimed.sourceRevision,
      summary: `${command.name} set to ${command.args}`,
    },
    "Complete command"
  )
  return `/${command.name} ${command.args}`
}

async function openNewScratchpad(page: Page, workspaceId: string, phone = false): Promise<void> {
  await page.goto(`/w/${workspaceId}`)
  if (phone) {
    await page.getByRole("button", { name: "New", exact: true }).tap({ timeout: 20_000 })
    await page.getByText("New Scratchpad", { exact: true }).tap()
  } else {
    await page.getByRole("button", { name: "+ New Scratchpad" }).click({ timeout: 20_000 })
  }
  await expect(page).toHaveURL(/\/s\/draft_/, { timeout: 10_000 })
}

const agentPill = (page: Page): Locator =>
  page.getByRole("button", { name: /Click to change|Companion|Quiet mode/ }).first()
const card = (page: Page): Locator => page.getByRole("dialog")
const agentRow = (page: Page): Locator => card(page).getByRole("combobox", { name: "Agent", exact: true })
const modelRow = (page: Page): Locator => card(page).getByRole("combobox", { name: "Model", exact: true })
const thinkingRow = (page: Page): Locator => card(page).getByRole("combobox", { name: "Thinking", exact: true })
const emptyScreen = (page: Page): Locator => page.locator("[data-slot='empty']")
const emptyScreenPicker = (page: Page, name: string): Locator =>
  emptyScreen(page).getByRole("combobox", { name, exact: true })
const commandRow = (page: Page, name: string): Locator =>
  page.getByRole("button").filter({ has: page.locator("code", { hasText: new RegExp(`^/${name}$`) }) })

async function pickInSelect(page: Page, trigger: Locator, option: string | RegExp, tap = false): Promise<void> {
  if (tap) await trigger.tap()
  else await trigger.click()
  const item = page.getByRole("option", { name: option })
  if (tap) await item.tap()
  else await item.click()
}

async function pickDeskAgent(page: Page, tap = false): Promise<void> {
  if (tap) await agentPill(page).tap()
  else await agentPill(page).click()
  await pickInSelect(page, agentRow(page), new RegExp(BOT_NAME), tap)
  await expect(modelRow(page)).toBeVisible()
}

async function watchCard(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __cardSamples: string[]; __cardWatch?: number; __cardLast?: string }
    w.__cardSamples = []
    w.__cardLast = undefined
    const read = (label: string) => {
      const labelEl = Array.from(document.querySelectorAll("label")).find((el) => el.textContent === label)
      if (!labelEl?.id) return "<absent>"
      const trigger = document.querySelector(`[aria-labelledby="${labelEl.id}"]`)
      return trigger ? (trigger.textContent ?? "").trim() || "<empty>" : "<absent>"
    }
    w.__cardWatch = window.setInterval(() => {
      const sample = `${read("Model")} | ${read("Thinking")}`
      if (w.__cardLast === sample) return
      w.__cardLast = sample
      w.__cardSamples.push(`${sample} @${Math.round(performance.now())}ms`)
    }, 16)
  })
}

const CARD_CLOSED = "<absent> | <absent>"

async function cardSamples(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (window as unknown as { __cardSamples: string[] }).__cardSamples.map((sample) => sample.replace(/ @\d+ms$/, ""))
  )
}

async function letCardWatcherSample(page: Page, ms: number): Promise<void> {
  await page.waitForTimeout(ms)
}

test.describe("Scratchpad session commands before the first message", () => {
  test.use({ actionTimeout: 10_000 })

  test("should greet the draft with the bot and offer its start values in the slash list and card", async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-a")
    try {
      await openNewScratchpad(page, machine.workspaceId)
      await expect(emptyScreen(page)).toContainText("Talk to Ariadne")
      await pickDeskAgent(page)
      await expect(modelRow(page)).toHaveText(SONNET)
      await expect(thinkingRow(page)).toHaveText("Low")
      await page.keyboard.press("Escape")
      await expect(modelRow(page)).toHaveCount(0)
      await expect(emptyScreen(page)).toContainText(`Talk to ${BOT_NAME}`)
      await expect(emptyScreenPicker(page, "Model")).toHaveText(SONNET)
      await expect(emptyScreenPicker(page, "Thinking")).toHaveText("low")
      await proof(page, "1-talk-to-empty-state.jpg")

      const editor = page.locator("[contenteditable='true']").first()
      await editor.click()
      await page.keyboard.type("/")
      const commandPopup = page.locator("[aria-label='Slash command suggestions']")
      await expect(commandPopup).toBeVisible()
      await expect(commandPopup.getByRole("option", { name: /^\/?model/ })).toBeVisible()
      await expect(commandPopup.getByRole("option", { name: /^\/?thinking/ })).toBeVisible()
      await commandPopup.getByRole("option", { name: /^\/?model/ }).click()
      const argPopup = page.locator("[aria-label='Command option suggestions']")
      await expect(argPopup.getByRole("option", { name: /Sonnet/ })).toBeVisible()
      await expect(argPopup.getByRole("option", { name: /Opus/ })).toBeVisible()
      await proof(page, "2-slash-model-list.jpg")
      await page.keyboard.press("Escape")
      await page.keyboard.press("ControlOrMeta+a")
      await page.keyboard.press("Backspace")

      await agentPill(page).click()
      await expect(modelRow(page)).toHaveText(SONNET)
      await expect(thinkingRow(page)).toHaveText("Low")
      await proof(page, "3-card-start-values.jpg")
      expect(await startable(page, machine)).toEqual([])
    } finally {
      await context.close()
    }
  })

  test("should store the card's model pick, start the session on it with the thinking pick, and run later card picks as commands", async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-b")
    try {
      await openNewScratchpad(page, machine.workspaceId)
      await pickDeskAgent(page)
      await watchCard(page)

      await pickInSelect(page, modelRow(page), "Opus")
      await expect(modelRow(page)).toHaveText(OPUS)
      await expect(thinkingRow(page)).toHaveText("Automatic")
      await letCardWatcherSample(page, 500)
      await expect(page).toHaveURL(/\/s\/draft_/)
      expect(await startable(page, machine)).toEqual([])
      await proof(page, "4-card-model-stored.jpg")
      await page.keyboard.press("Escape")
      await expect
        .poll(async () => (await cardSamples(page)).at(-1), "the sampler sees the card closed before it reopens")
        .toBe(CARD_CLOSED)
      await expect(emptyScreenPicker(page, "Model")).toHaveText(OPUS)
      await expect(emptyScreenPicker(page, "Thinking")).toHaveText("automatic thinking")
      await agentPill(page).click()

      await pickInSelect(page, thinkingRow(page), "high")
      await expect(thinkingRow(page)).toHaveText("High")
      await expect(page).not.toHaveURL(/\/s\/draft_/, { timeout: 10_000 })
      await letCardWatcherSample(page, 1_500)
      await expect(modelRow(page), "card stays open across the pick that creates the scratchpad").toBeVisible()
      await expect(commandRow(page, "thinking")).toContainText("high")
      await expect(commandRow(page, "thinking")).toContainText("running")
      await expect(commandRow(page, "model")).toHaveCount(0)
      expect
        .soft(await cardSamples(page), "card rows never flicker or regress while picking")
        .toEqual([`${SONNET} | Low`, `${OPUS} | Automatic`, CARD_CLOSED, `${OPUS} | Automatic`, `${OPUS} | High`])
      await page.keyboard.press("Escape")
      await expect(modelRow(page)).toHaveCount(0)
      await proof(page, "4b-timeline-waiting.jpg")
      await agentPill(page).click()
      await expect(modelRow(page)).toHaveText(OPUS)
      await expect(thinkingRow(page)).toHaveText("High")
      await watchCard(page)

      const session = await waitForStartable(page, machine)
      expect(session.model).toBe("opus")
      await sessionPresence(page, machine, session, { model: "opus", thinking: "low" })
      await letCardWatcherSample(page, 1_000)
      expect(await runNextCommand(page, machine, session)).toBe("/thinking high")
      await sessionPresence(page, machine, session, { model: "opus", thinking: "high" })

      await expect(commandRow(page, "thinking")).toContainText("thinking set to high")
      await expect(modelRow(page)).toHaveText(OPUS)
      await expect(thinkingRow(page)).toHaveText("High")
      expect(await startable(page, machine)).toEqual([])
      await letCardWatcherSample(page, 500)
      await proof(page, "5-session-online-completed.jpg")
      expect(await cardSamples(page), "card rows hold steady while the session runs the command").toEqual([
        `${OPUS} | High`,
      ])

      await pickInSelect(page, modelRow(page), "Sonnet")
      await expect(modelRow(page)).toHaveText(SONNET)
      expect(await runNextCommand(page, machine, session)).toBe("/model sonnet")
      await sessionPresence(page, machine, session, { model: "sonnet", thinking: "high" })
      await expect(commandRow(page, "model")).toContainText("model set to sonnet")
      await expect(modelRow(page)).toHaveText(SONNET)
      await page.keyboard.press("Escape")
      await expect(modelRow(page)).toHaveCount(0)
      await proof(page, "5b-timeline-completed.jpg")
    } finally {
      await context.close()
    }
  })

  test("should run a typed /model before the first message on the session it starts", async ({ browser }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-c")
    try {
      await openNewScratchpad(page, machine.workspaceId)
      await pickDeskAgent(page)
      await page.keyboard.press("Escape")
      const editor = page.locator("[contenteditable='true']").first()
      await editor.click()
      await page.keyboard.type("/model")
      await page
        .locator("[aria-label='Slash command suggestions']")
        .getByRole("option", { name: /^\/?model/ })
        .click()
      const argPopup = page.locator("[aria-label='Command option suggestions']")
      await expect(argPopup).toBeVisible()
      await page.keyboard.type("opus")
      await expect(argPopup.getByRole("option", { name: /Opus/ })).toHaveAttribute("aria-selected", "true")
      await page.keyboard.press("Enter")
      await expect(argPopup).not.toBeVisible()
      await expect(editor).toHaveText(/^\/model opus\s*$/)
      await page.keyboard.press("Enter")
      await expect(page).not.toHaveURL(/\/s\/draft_/, { timeout: 10_000 })
      await expect(commandRow(page, "model")).toContainText("running")

      const session = await waitForStartable(page, machine)
      await agentPill(page).click()
      await expect(modelRow(page)).toHaveText(OPUS)
      await watchCard(page)
      await sessionPresence(page, machine, session, { model: "sonnet", thinking: "low" })
      await letCardWatcherSample(page, 1_000)
      expect(await runNextCommand(page, machine, session)).toBe("/model opus")
      await sessionPresence(page, machine, session, { model: "opus", thinking: "low" })
      await expect(commandRow(page, "model")).toContainText("model set to opus")
      await expect(modelRow(page)).toHaveText(OPUS)
      await expect(thinkingRow(page)).toHaveText("Low")
      await letCardWatcherSample(page, 500)
      expect(await cardSamples(page), "card rows never flicker or regress").toEqual([`${OPUS} | Low`])
    } finally {
      await context.close()
    }
  })

  test("should fail the waiting command with a fixed reason when the session cannot start", async ({ browser }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-d")
    try {
      await openNewScratchpad(page, machine.workspaceId)
      await pickDeskAgent(page)
      await pickInSelect(page, thinkingRow(page), "high")
      await expect(page).not.toHaveURL(/\/s\/draft_/, { timeout: 10_000 })
      await page.keyboard.press("Escape")
      await expect(commandRow(page, "thinking")).toContainText("running")

      const session = await waitForStartable(page, machine)
      const machineText = "The desk machine has no T3 Code binary on PATH."
      await runtimeApi(page, machine).post(
        "/bot-runtime/sessions/start-failed",
        { instanceId: session!.instanceId, runtimeSessionId: session!.runtimeSessionId, message: machineText },
        "Report start failure"
      )
      await expect(commandRow(page, "thinking")).toContainText("failed: The session could not start.")
      await expect(commandRow(page, "thinking")).not.toContainText(machineText)
      await expect(page.getByText(machineText), "the owner's notice carries the machine's own text").toBeVisible()
      await proof(page, "6-start-failed.jpg")
    } finally {
      await context.close()
    }
  })

  test("should offer no model or thinking level for a persona, and no pickers at all while quiet", async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-e")
    try {
      await openNewScratchpad(page, machine.workspaceId)
      await expect(emptyScreen(page)).toContainText("Talk to Ariadne")
      await expect(emptyScreenPicker(page, "Model")).toHaveCount(0)
      await expect(emptyScreenPicker(page, "Thinking")).toHaveCount(0)
      await agentPill(page).click()
      await expect(agentRow(page)).toBeVisible()
      await expect(modelRow(page)).toHaveCount(0)
      await expect(thinkingRow(page)).toHaveCount(0)
      await proof(page, "e-persona-card.jpg")

      await pickInSelect(page, agentRow(page), new RegExp(BOT_NAME))
      await expect(modelRow(page)).toBeVisible()
      await page.getByRole("radio", { name: "Quiet" }).click()
      await expect(modelRow(page)).toHaveCount(0)
      await expect(thinkingRow(page)).toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(agentRow(page)).toHaveCount(0)
      await expect(page.getByText("Start a conversation")).toBeVisible()
      await expect(emptyScreen(page).getByRole("combobox")).toHaveCount(0)
      await proof(page, "e-quiet-empty-state.jpg")
    } finally {
      await context.close()
    }
  })

  test("should pick the agent and model on the empty screen without starting a session, then start on them", async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-g")
    try {
      await openNewScratchpad(page, machine.workspaceId)
      await expect(emptyScreenPicker(page, "Agent")).toHaveText("Ariadne")
      await proof(page, "8-empty-screen-persona.jpg")
      await pickInSelect(page, emptyScreenPicker(page, "Agent"), new RegExp(BOT_NAME))
      await expect(emptyScreenPicker(page, "Agent")).toHaveText(BOT_NAME)
      await expect(emptyScreenPicker(page, "Model")).toHaveText(SONNET)
      await expect(emptyScreenPicker(page, "Thinking")).toHaveText("low")
      await proof(page, "8b-empty-screen-bot.jpg")

      await emptyScreenPicker(page, "Model").click()
      await expect(page.getByRole("option", { name: "Opus" })).toBeVisible()
      await proof(page, "8c-empty-screen-model-list.jpg")
      await page.keyboard.type("openc")
      await expect(page.getByRole("option")).toHaveText(["OpusOpenCode"])
      await proof(page, "8c2-empty-screen-model-filtered.jpg")
      await page.getByRole("option", { name: "Opus" }).click()
      await expect(emptyScreenPicker(page, "Model")).toHaveText(OPUS)
      await expect(emptyScreenPicker(page, "Thinking")).toHaveText("automatic thinking")
      await expect(page).toHaveURL(/\/s\/draft_/)
      expect(await startable(page, machine)).toEqual([])
      await proof(page, "8d-empty-screen-model-picked.jpg")

      await pickInSelect(page, emptyScreenPicker(page, "Thinking"), "high")
      await expect(page).not.toHaveURL(/\/s\/draft_/, { timeout: 10_000 })
      await expect(commandRow(page, "thinking")).toContainText("high")
      const session = await waitForStartable(page, machine)
      expect(session.model).toBe("opus")
      await sessionPresence(page, machine, session, { model: "opus", thinking: "low" })
      expect(await runNextCommand(page, machine, session)).toBe("/thinking high")
      await expect(commandRow(page, "thinking")).toContainText("thinking set to high")
      await proof(page, "8e-thinking-picked-session-started.jpg")
    } finally {
      await context.close()
    }
  })

  test("should pick the agent and model on the empty screen by touch on a phone", async ({ browser }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-h", { viewport: PHONE, hasTouch: true })
    try {
      await openNewScratchpad(page, machine.workspaceId, true)
      await pickInSelect(page, emptyScreenPicker(page, "Agent"), new RegExp(BOT_NAME), true)
      await expect(emptyScreenPicker(page, "Agent")).toHaveText(BOT_NAME)
      await proof(page, "9-mobile-empty-screen-bot.jpg")
      await emptyScreenPicker(page, "Model").tap()
      await expect(page.getByRole("option", { name: "Opus" })).toBeInViewport({ ratio: 1 })
      await proof(page, "9a-mobile-model-drawer.jpg")
      await page.getByRole("option", { name: "Opus" }).tap()
      await expect(emptyScreenPicker(page, "Model")).toHaveText(OPUS)
      await expect(page).toHaveURL(/\/s\/draft_/)
      await proof(page, "9b-mobile-empty-screen-model-picked.jpg")

      await pickInSelect(page, emptyScreenPicker(page, "Thinking"), "high", true)
      await expect(page).not.toHaveURL(/\/s\/draft_/, { timeout: 10_000 })
      expect((await waitForStartable(page, machine)).model).toBe("opus")
    } finally {
      await context.close()
    }
  })

  test("should offer Automatic for a machine that names no start model, and go back to it after a pick", async ({
    browser,
  }) => {
    test.setTimeout(90_000)
    const { context, page, machine } = await setup(browser, "sess-i")
    try {
      await postStarter(page, machine, {})
      await openNewScratchpad(page, machine.workspaceId)
      await pickInSelect(page, emptyScreenPicker(page, "Agent"), new RegExp(BOT_NAME))
      await expect(emptyScreenPicker(page, "Model")).toHaveText("Automatic")
      await expect(emptyScreenPicker(page, "Thinking")).toHaveText("automatic thinking")
      await proof(page, "10-empty-screen-automatic.jpg")

      await pickInSelect(page, emptyScreenPicker(page, "Model"), "Opus")
      await expect(emptyScreenPicker(page, "Model")).toHaveText(OPUS)
      await pickInSelect(page, emptyScreenPicker(page, "Model"), "Automatic")
      await expect(emptyScreenPicker(page, "Model")).toHaveText("Automatic")

      await agentPill(page).click()
      await expect(modelRow(page)).toHaveText("Automatic")
      await expect(thinkingRow(page)).toHaveText("Automatic")
      await proof(page, "10b-card-automatic.jpg")
      await expect(page).toHaveURL(/\/s\/draft_/)
      expect(await startable(page, machine)).toEqual([])
    } finally {
      await context.close()
    }
  })

  test("should offer the rows by touch on a phone, in the draft card and in the created scratchpad's sheet", async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const { context, page, machine } = await setup(browser, "sess-f", { viewport: PHONE, hasTouch: true })
    try {
      await openNewScratchpad(page, machine.workspaceId, true)
      await pickDeskAgent(page, true)
      await expect(modelRow(page)).toHaveText(SONNET)
      await expect(thinkingRow(page)).toHaveText("Low")
      await proof(page, "7-mobile-card.jpg")

      await modelRow(page).tap()
      await expect(page.getByRole("option", { name: "Opus" })).toBeInViewport({ ratio: 1 })
      await proof(page, "7a-mobile-card-model-drawer.jpg")
      await page.getByRole("option", { name: "Opus" }).tap()
      await expect(modelRow(page)).toHaveText(OPUS)
      await expect(page).toHaveURL(/\/s\/draft_/)
      await pickInSelect(page, thinkingRow(page), "high", true)
      await expect(page).not.toHaveURL(/\/s\/draft_/, { timeout: 10_000 })
      await letCardWatcherSample(page, 1_000)
      await proof(page, "7b-mobile-card-after-pick.jpg")
      await expect.soft(modelRow(page), "card stays open across the pick that creates the scratchpad").toHaveText(OPUS)
      await page.keyboard.press("Escape")
      await expect(commandRow(page, "thinking")).toContainText("running")

      const session = await waitForStartable(page, machine)
      expect(session.model).toBe("opus")
      await sessionPresence(page, machine, session, { model: "opus", thinking: "low" })
      expect(await runNextCommand(page, machine, session)).toBe("/thinking high")
      await sessionPresence(page, machine, session, { model: "opus", thinking: "high" })
      await expect(commandRow(page, "thinking")).toContainText("thinking set to high")

      await page.getByRole("button", { name: /stream details and actions/ }).tap()
      await expect(modelRow(page)).toHaveText(OPUS)
      await expect(thinkingRow(page)).toHaveText("High")
      await pickInSelect(page, modelRow(page), "Sonnet", true)
      await expect(modelRow(page)).toHaveText(SONNET)
      await proof(page, "7c-mobile-sheet-live.jpg")
      expect(await runNextCommand(page, machine, session)).toBe("/model sonnet")
      await sessionPresence(page, machine, session, { model: "sonnet", thinking: "high" })
      await expect(modelRow(page)).toHaveText(SONNET)
    } finally {
      await context.close()
    }
  })
})
