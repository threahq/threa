import { test, expect, type Page } from "@playwright/test"
import {
  at,
  createChannel,
  drag,
  expectApiOk,
  generateTestId,
  loginAndCreateWorkspace,
  loginInNewContext,
  messagePosted,
  panesSettled,
  workspaceIdFromUrl,
} from "./helpers"
import { seedStream } from "./perf-fixtures"
import { installRenderCounter, measureRenders, type RenderSample } from "./render-counter"
import { ENCRYPTED_RENDER_BUDGETS, RENDER_BUDGETS, type RenderBudget } from "./render-budgets"

test.describe.configure({ timeout: 300_000, retries: 0 })

const REPETITIONS = 5
const SEED_COUNT = 30
const TOP_COMPONENTS = 15
const BUDGETS_FILE = "tests/browser/render-budgets.ts"
const REPRO =
  "PLAYWRIGHT_PROD_FRONTEND=1 bunx playwright test tests/browser/render-budget.spec.ts --workers=1 --reporter=line"

async function postMessage(page: Page, workspaceId: string, streamId: string, content: string): Promise<void> {
  await expectApiOk(
    await page.request.post(`/api/workspaces/${workspaceId}/messages`, { data: { streamId, content } }),
    `Post "${content}"`
  )
}

function streamIdFromUrl(page: Page): string {
  return page.url().match(/\/s\/([^/?]+)/)![1]!
}

function topComponents(sample: RenderSample): string {
  return Object.entries(sample.byComponent)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_COMPONENTS)
    .map(([name, count]) => `    ${String(count).padStart(6)}  ${name}`)
    .join("\n")
}

function checkBudget(action: string, samples: RenderSample[], budget: RenderBudget): void {
  const sorted = [...samples].sort((a, b) => a.renders - b.renders)
  const lowest = sorted[0]!
  const median = sorted[Math.floor(sorted.length / 2)]!
  const counts = samples.map((s) => s.renders)
  const { baseline, tolerance } = budget
  const max = Math.floor(baseline * (1 + tolerance))
  const min = Math.ceil(baseline * (1 - tolerance))
  console.log(
    `render-budget "${action}": lowest ${lowest.renders}, median ${median.renders} (samples ${counts.join(", ")}), baseline ${baseline}`
  )

  const facts = (judged: RenderSample, judgedAs: string): string => {
    const delta = Math.round(((judged.renders - baseline) / baseline) * 100)
    return [
      `Action: ${action}`,
      `Samples (component renders per repetition): ${counts.join(", ")}`,
      `Judged on ${judgedAs}: ${judged.renders}`,
      `Baseline: ${baseline}; allowed range ${min}..${max} (±${tolerance * 100}%); measured ${delta > 0 ? "+" : ""}${delta}%`,
      `Top ${TOP_COMPONENTS} components in that sample:\n${topComponents(judged)}`,
      `Baselines live in ${BUDGETS_FILE}.`,
      `Reproduce: ${REPRO}`,
      "Run the same command on main and compare the component lists to see what changed.",
      "Prod builds minify component names. Rerun without PLAYWRIGHT_PROD_FRONTEND=1 for readable names: the dev server's counts sit inside the same band.",
    ].join("\n")
  }

  if (lowest.renders > max) {
    expect
      .soft(
        lowest.renders,
        `RENDER REGRESSION: "${action}" re-renders more components than its baseline.\n` +
          `${facts(lowest, "the lowest sample (every repetition is above the range)")}\n` +
          "Find what re-renders (the top components above point at it) and fix the fan-out. " +
          "Do not raise the baseline unless the PR justifies the extra renders."
      )
      .toBeLessThanOrEqual(max)
  } else if (median.renders < min) {
    expect
      .soft(
        median.renders,
        `RENDER IMPROVEMENT: "${action}" renders fewer components than its baseline.\n` +
          `${facts(median, "the median sample (most repetitions are below the range)")}\n` +
          `Lower the baseline for "${action}" in ${BUDGETS_FILE} to ${median.renders}.`
      )
      .toBeGreaterThanOrEqual(min)
  }
}

test("component render counts stay within their budgets", async ({ page, browser }) => {
  await installRenderCounter(page)
  const { testId } = await loginAndCreateWorkspace(page, "render-budget")
  const workspaceId = workspaceIdFromUrl(page)

  const backgroundName = `rb-background-${testId}`
  await createChannel(page, backgroundName)
  const backgroundStreamId = streamIdFromUrl(page)

  const otherName = `rb-other-${testId}`
  await createChannel(page, otherName)
  const otherStreamId = streamIdFromUrl(page)
  const otherLastSeed = await seedStream(page, workspaceId, otherStreamId, SEED_COUNT, `other-${testId}`)

  const mainName = `rb-main-${testId}`
  await createChannel(page, mainName)
  const mainStreamId = streamIdFromUrl(page)
  const mainLastSeed = await seedStream(page, workspaceId, mainStreamId, SEED_COUNT, `main-${testId}`)

  const sender = await loginInNewContext(browser, `rb-sender-${testId}@example.com`, `RB Sender ${testId}`)
  await expectApiOk(
    await sender.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
      data: { role: "member", name: `RB Sender ${testId}` },
    }),
    "Sender joins the workspace"
  )
  for (const streamId of [mainStreamId, backgroundStreamId]) {
    await expectApiOk(
      await sender.page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`, { data: {} }),
      "Sender joins the channel"
    )
    await expect
      .poll(
        async () =>
          (
            await sender.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
              data: { streamId, content: `sender-ready-${generateTestId()}` },
            })
          ).status(),
        { timeout: 10_000, message: "the sender's first post should be accepted after joining" }
      )
      .toBe(201)
  }

  const timeline = page.getByTestId("stream-timeline")
  const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").first()
  const mainLink = page.locator(`a[href*="/s/${mainStreamId}"]`).first()
  const otherLink = page.locator(`a[href*="/s/${otherStreamId}"]`).first()
  const backgroundLink = page.locator(`a[href*="/s/${backgroundStreamId}"]`).first()
  const otherSidebarRow = page
    .getByRole("navigation", { name: "Sidebar navigation" })
    .getByRole("link", { name: `#${otherName}` })
  const otherPane = page.locator(`[data-panel-tab="${otherStreamId}"]`)
  const lastSeed = (content: string) => timeline.getByText(content)

  const openStream = async (link: typeof mainLink, name: string, lastContent: string) => {
    await link.click()
    await expect(page.getByRole("heading", { name: `#${name}`, level: 1 })).toBeVisible({ timeout: 15_000 })
    await expect(lastSeed(lastContent)).toBeVisible({ timeout: 15_000 })
  }

  await page.reload()
  await expect(lastSeed(mainLastSeed)).toBeVisible({ timeout: 30_000 })
  await openStream(otherLink, otherName, otherLastSeed)
  await openStream(mainLink, mainName, mainLastSeed)

  const samples: Record<keyof typeof RENDER_BUDGETS, RenderSample[]> = {
    "type 5 characters": [],
    "incoming message in the open stream": [],
    "message in another stream": [],
    "switch stream (warm)": [],
    "drop a pane beside the open stream": [],
    "drop a pane: renders before the glide's first frame": [],
    "close the dropped pane": [],
  }

  const sendSamples: RenderSample[] = []

  let latestMainText = mainLastSeed

  for (let rep = 0; rep < REPETITIONS; rep++) {
    const typed = `say-${rep}`
    await composer.click()
    samples["type 5 characters"].push(
      await measureRenders(page, "type 5 characters", async () => {
        await composer.pressSequentially(typed, { delay: 100 })
        await expect(composer).toHaveText(typed)
      })
    )

    sendSamples.push(
      await measureRenders(page, "send a message", async () => {
        await page.keyboard.press("Enter")
        await expect(timeline.getByText(typed, { exact: true })).toBeVisible()
        await expect(composer).toHaveText("")
      })
    )

    const incoming = `incoming-${rep}-${generateTestId()}`
    samples["incoming message in the open stream"].push(
      await measureRenders(page, "incoming message in the open stream", async () => {
        const readCommit = page.waitForResponse(
          (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/streams/${mainStreamId}/read`)
        )
        await postMessage(sender.page, workspaceId, mainStreamId, incoming)
        latestMainText = incoming
        await expect(timeline.getByText(incoming, { exact: true })).toBeVisible()
        await readCommit
      })
    )

    const elsewhere = `elsewhere-${rep}-${generateTestId()}`
    samples["message in another stream"].push(
      await measureRenders(page, "message in another stream", async () => {
        await postMessage(sender.page, workspaceId, backgroundStreamId, elsewhere)
        await expect(backgroundLink).toContainText(elsewhere)
      })
    )

    samples["switch stream (warm)"].push(
      await measureRenders(page, "switch stream (warm)", () => openStream(otherLink, otherName, otherLastSeed))
    )
    await openStream(mainLink, mainName, latestMainText)

    const beside = await at(page.getByTestId("main-pane"), 0.95, 0.4)
    const drop = await measureRenders(page, "drop a pane beside the open stream", async () => {
      await drag(page, otherSidebarRow, beside)
      await expect(otherPane.getByTestId("stream-timeline").getByText(otherLastSeed)).toBeVisible({
        timeout: 15_000,
      })
      await panesSettled(page)
    })
    samples["drop a pane beside the open stream"].push(drop)
    if (!drop.beforeGlide)
      throw new Error("drop a pane beside the open stream: no pane glided into the new arrangement")
    samples["drop a pane: renders before the glide's first frame"].push(drop.beforeGlide)
    samples["close the dropped pane"].push(
      await measureRenders(page, "close the dropped pane", async () => {
        await otherPane.getByRole("button", { name: "Close", exact: true }).click()
        await expect(otherPane).toHaveCount(0)
        await panesSettled(page)
      })
    )
    await expect(page.getByRole("heading", { name: `#${mainName}`, level: 1 })).toBeVisible()
  }

  console.log(`render-budget "send a message" (not gated): ${sendSamples.map((s) => s.renders).join(", ")}`)
  for (const action of Object.keys(samples) as (keyof typeof RENDER_BUDGETS)[])
    checkBudget(action, samples[action], RENDER_BUDGETS[action])
  await sender.context.close()
})

const PASSPHRASE = "correct horse battery staple"
const ENCRYPTED_REPETITIONS = 3
const KEY_WRAPS_PATH = /\/streams\/[^/]+\/e2e\/key-wraps$/
const PLACEHOLDER = "[data-decrypting-placeholder]"

type PlaceholderWindow = Window & { __placeholders?: { count: number; observer: MutationObserver } }

async function setUpEncryptionWithPassphrase(page: Page): Promise<void> {
  await page.getByRole("button", { name: "New", exact: true }).click()
  await page.getByRole("menuitem", { name: /New Encrypted Scratchpad/i }).click()
  const setup = page.getByRole("dialog")
  await expect(setup.getByText("Set up encrypted scratchpads")).toBeVisible({ timeout: 10_000 })
  await setup.getByRole("button", { name: "Use a passphrase instead" }).click()
  await setup.locator("#e2e-passphrase").fill(PASSPHRASE)
  await setup.locator("#e2e-passphrase-confirm").fill(PASSPHRASE)
  const trustDevice = setup.locator("#e2e-setup-trust-device")
  if (!(await trustDevice.isChecked())) await trustDevice.check()
  await setup.getByRole("button", { name: "Continue" }).click()
  await expect(setup.getByText("Save your recovery code")).toBeVisible({ timeout: 15_000 })
  await setup.locator("#e2e-recovery-saved").check()
  await setup.getByRole("button", { name: "Continue" }).click()
  await expect(setup).toHaveCount(0)
  await expect(page.getByRole("button", { name: /End-to-end encrypted/i })).toBeVisible({ timeout: 15_000 })
}

function countKeyWrapGets(page: Page): () => number {
  let count = 0
  page.on("request", (request) => {
    if (request.method() === "GET" && KEY_WRAPS_PATH.test(new URL(request.url()).pathname)) count++
  })
  return () => count
}

async function startCountingPlaceholders(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const state = { count: 0, observer: new MutationObserver(() => {}) }
    state.observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue
          if (node.matches(selector)) state.count++
          state.count += node.querySelectorAll(selector).length
        }
    })
    state.observer.observe(document.body, { childList: true, subtree: true })
    ;(window as PlaceholderWindow).__placeholders = state
  }, PLACEHOLDER)
}

async function stopCountingPlaceholders(page: Page): Promise<number> {
  return page.evaluate(() => {
    const state = (window as PlaceholderWindow).__placeholders!
    state.observer.disconnect()
    return state.count
  })
}

test("encrypted scratchpad render counts stay within their budgets", async ({ page }) => {
  await installRenderCounter(page)
  const { testId } = await loginAndCreateWorkspace(page, "render-budget-e2e")

  const plainName = `rb-plain-${testId}`
  await createChannel(page, plainName)
  const plainLink = page.locator(`a[href*="/s/${streamIdFromUrl(page)}"]`).first()

  await setUpEncryptionWithPassphrase(page)
  const scratchpadId = streamIdFromUrl(page)
  const scratchpadLink = page.locator(`a[href*="/s/${scratchpadId}"]`).first()
  const timeline = page.getByTestId("stream-timeline")
  const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").first()

  let lastSeed = ""
  for (let i = 1; i <= SEED_COUNT; i++) {
    lastSeed = `sealed-${testId} msg-${String(i).padStart(4, "0")}`
    await composer.click()
    await composer.pressSequentially(lastSeed)
    const persisted = messagePosted(page)
    await page.keyboard.press("Enter")
    await expect(timeline.getByText(lastSeed, { exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(composer).toHaveText("")
    await persisted
  }

  const keyWrapGets = countKeyWrapGets(page)
  const samples = {
    "open encrypted scratchpad (cold)": [] as RenderSample[],
    "type 5 characters (encrypted)": [] as RenderSample[],
    "send (encrypted)": [] as RenderSample[],
  }
  const placeholders: number[] = []
  const openWrapGets: number[] = []
  const sendWrapGets: number[] = []
  const openMs: number[] = []

  for (let rep = 0; rep < ENCRYPTED_REPETITIONS; rep++) {
    await plainLink.click()
    await expect(page.getByRole("heading", { name: `#${plainName}`, level: 1 })).toBeVisible({ timeout: 15_000 })
    await page.reload()
    await expect(page.getByRole("heading", { name: `#${plainName}`, level: 1 })).toBeVisible({ timeout: 30_000 })

    const wrapGetsBeforeOpen = keyWrapGets()
    let openedAt = 0
    samples["open encrypted scratchpad (cold)"].push(
      await measureRenders(page, "open encrypted scratchpad (cold)", async () => {
        await startCountingPlaceholders(page)
        openedAt = Date.now()
        await scratchpadLink.click()
        await expect(timeline.getByText(lastSeed, { exact: true })).toBeVisible({ timeout: 30_000 })
        openMs.push(Date.now() - openedAt)
      })
    )
    placeholders.push(await stopCountingPlaceholders(page))
    openWrapGets.push(keyWrapGets() - wrapGetsBeforeOpen)

    const typed = `say-${rep}`
    await composer.click()
    samples["type 5 characters (encrypted)"].push(
      await measureRenders(page, "type 5 characters (encrypted)", async () => {
        await composer.pressSequentially(typed, { delay: 100 })
        await expect(composer).toHaveText(typed)
      })
    )

    const wrapGetsBeforeSend = keyWrapGets()
    samples["send (encrypted)"].push(
      await measureRenders(page, "send (encrypted)", async () => {
        const persisted = messagePosted(page)
        await page.keyboard.press("Enter")
        await expect(timeline.getByText(typed, { exact: true })).toBeVisible()
        await expect(composer).toHaveText("")
        await persisted
      })
    )
    sendWrapGets.push(keyWrapGets() - wrapGetsBeforeSend)
    lastSeed = typed
  }

  console.log(
    [
      `encrypted open: placeholders ${placeholders.join(", ")}`,
      `key-wrap GETs on open ${openWrapGets.join(", ")}, on send ${sendWrapGets.join(", ")}`,
      `ms to last message ${openMs.join(", ")}`,
    ].join("; ")
  )
  expect
    .soft(placeholders, "a cold open should paint decrypted messages, never decrypting placeholders")
    .toEqual(placeholders.map(() => 0))
  expect.soft(openWrapGets, "a cold open should fetch the stream's key wraps once").toEqual(openWrapGets.map(() => 1))
  expect.soft(sendWrapGets, "a send should reuse the cached key wraps").toEqual(sendWrapGets.map(() => 0))
  for (const action of Object.keys(samples) as (keyof typeof ENCRYPTED_RENDER_BUDGETS)[])
    checkBudget(action, samples[action], ENCRYPTED_RENDER_BUDGETS[action])
})
