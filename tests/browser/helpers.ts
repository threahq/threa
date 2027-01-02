import { randomUUID } from "crypto"
import {
  expect,
  test,
  type Page,
  type Browser,
  type BrowserContext,
  type APIResponse,
  type Locator,
} from "@playwright/test"

export async function expectApiOk(response: APIResponse, action: string): Promise<void> {
  if (response.ok()) {
    return
  }

  const body = await response.text().catch(() => "<failed to read response body>")
  throw new Error(`${action} failed: ${response.status()} ${response.statusText()} - ${body}`)
}

export async function sendApiOk(send: () => Promise<APIResponse>, action: string): Promise<APIResponse> {
  const response = await send()
  await expectApiOk(response, action)
  return response
}

export async function enrollWorkspaceFlag(page: Page, workspaceId: string, flag: string, value = "on"): Promise<void> {
  await setFlagOverride(page, workspaceId, "workspace", workspaceId, flag, value)
}

async function setFlagOverride(
  page: Page,
  workspaceId: string,
  subjectType: "workspace" | "user",
  subjectId: string,
  flag: string,
  value: string
): Promise<void> {
  const backendPort = process.env.PLAYWRIGHT_BACKEND_PORT
  const internalApiKey = process.env.PLAYWRIGHT_INTERNAL_API_KEY
  if (!backendPort || !internalApiKey) throw new Error("Browser test feature-flag fixture is unavailable")
  await expectApiOk(
    await page.request.post(`http://localhost:${backendPort}/internal/feature-flags`, {
      headers: { "x-internal-api-key": internalApiKey },
      data: { workspaceId, subjectType, subjectId, overrides: { [flag]: value } },
    }),
    `Enroll ${subjectType} in ${flag}`
  )
}

export interface DevLoginUser {
  id: string
  email: string
  name: string
}

export async function devLogin(
  page: Page,
  email: string,
  name: string,
  options?: { intent?: "add" }
): Promise<DevLoginUser> {
  const controlPlanePort = process.env.PLAYWRIGHT_CONTROL_PLANE_PORT
  if (!controlPlanePort) throw new Error("Browser login fixture requires PLAYWRIGHT_CONTROL_PLANE_PORT")
  const loginResponse = await page.request.post(`http://localhost:${controlPlanePort}/api/dev/login`, {
    data: options?.intent ? { email, name, intent: options.intent } : { email, name },
  })
  await expectApiOk(loginResponse, options?.intent === "add" ? "Stub auth add-account" : "Stub auth login")
  return ((await loginResponse.json()) as { user: DevLoginUser }).user
}

export function generateTestId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
}

export async function runOnIndexedDb(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(StorageManager.prototype, "getDirectory", { value: undefined, configurable: true })
  })
}

export async function loginAndCreateWorkspace(
  page: Page,
  prefix: string
): Promise<{ testId: string; email: string; name: string; workspaceName: string }> {
  const startedAt = Date.now()
  const { workspaceId, ...metadata } = await loginAndCreateWorkspaceViaApi(page, prefix)
  await page.goto(`/w/${workspaceId}`)
  const limit = test.info().timeout
  const remaining = limit > 0 ? limit - (Date.now() - startedAt) - 5_000 : 20_000
  const readyBudget = Math.max(1_000, Math.min(20_000, remaining))
  await expect(page.getByRole("button", { name: "+ New Scratchpad" })).toBeVisible({ timeout: readyBudget })
  return metadata
}

export async function loginAndCreateWorkspaceViaApi(
  page: Page,
  prefix: string
): Promise<{ testId: string; email: string; name: string; workspaceName: string; workspaceId: string }> {
  const testId = generateTestId()
  const email = `${prefix}-${testId}@example.com`
  const name = `${prefix} ${testId}`
  const workspaceName = `${prefix} WS ${testId}`

  await devLogin(page, email, name)

  const controlPlanePort = process.env.PLAYWRIGHT_CONTROL_PLANE_PORT
  if (!controlPlanePort) throw new Error("Browser workspace fixture requires PLAYWRIGHT_CONTROL_PLANE_PORT")
  const createWorkspaceResponse = await page.request.post(`http://localhost:${controlPlanePort}/api/workspaces`, {
    data: { name: workspaceName },
  })
  await expectApiOk(createWorkspaceResponse, "Workspace creation")
  const createWorkspaceBody = (await createWorkspaceResponse.json()) as {
    workspace?: { id?: string }
  }
  const workspaceId = createWorkspaceBody.workspace?.id
  if (!workspaceId) {
    throw new Error("Workspace creation response is missing workspace.id")
  }

  await waitForWorkspaceProvisioned(page, workspaceId)
  await setAllSidebarPreset(page, workspaceId)
  return { testId, email, name, workspaceName, workspaceId }
}

export async function setAllSidebarPreset(page: Page, workspaceId: string): Promise<void> {
  const response = await page.request.patch(`/api/workspaces/${workspaceId}/sidebar-config`, {
    data: {
      basePreset: "all",
      sections: [
        { id: "scratchpads", spec: { kind: "type", streamType: "scratchpad" } },
        { id: "channels", spec: { kind: "type", streamType: "channel" } },
        { id: "dms", spec: { kind: "type", streamType: "dm" } },
      ],
    },
  })
  await expectApiOk(response, "Set All sidebar preset")
}

export async function expandCollapsedSidebarSections(page: Page): Promise<void> {
  const sidebar = page.getByRole("navigation", { name: "Sidebar navigation" })
  for (let i = 0; i < 6; i += 1) {
    const collapsed = sidebar.locator('[role="button"][aria-expanded="false"]')
    const count = await collapsed.count()
    if (count === 0) break
    await collapsed.first().click()
    await expect(collapsed).toHaveCount(count - 1)
  }
}

export async function openPhoneSidebar(page: Page): Promise<void> {
  const collapse = page.getByRole("navigation", { name: "Sidebar navigation" }).getByRole("button", {
    name: "Collapse sidebar",
  })
  if (await collapse.isVisible()) return
  await page
    .locator('button[aria-label="Pin sidebar"]:not(aside button)')
    .filter({ visible: true })
    .first()
    .click({ timeout: 20_000 })
  await expect(collapse).toBeVisible({ timeout: 15_000 })
}

export function workspaceIdFromUrl(page: Page): string {
  const match = page.url().match(/\/w\/([^/?]+)/)
  if (!match) throw new Error(`Could not extract workspaceId from URL: ${page.url()}`)
  return match[1]
}

export async function loginInNewContext(
  browser: Browser,
  email: string,
  name: string
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext()
  const page = await context.newPage()

  await devLogin(page, email, name)

  return { context, page }
}

export async function switchToAllView(page: Page): Promise<void> {
  const channelsHeading = page.getByRole("heading", { name: "Channels", level: 3 })
  const alreadyAllView = await channelsHeading
    .waitFor({ state: "visible", timeout: 3000 })
    .then(() => true)
    .catch(() => false)
  if (alreadyAllView) return

  await setAllSidebarPreset(page, workspaceIdFromUrl(page))
  await page.reload()
  await expect(channelsHeading).toBeVisible({ timeout: 10000 })
}

export async function waitForWorkspaceProvisioned(page: Page, workspaceId: string): Promise<void> {
  await expect
    .poll(async () => (await page.request.get(`/api/workspaces/${workspaceId}`)).ok(), {
      message: `Workspace ${workspaceId} not provisioned on regional backend within timeout`,
      timeout: 10000,
      intervals: [100, 200, 500, 1000],
    })
    .toBe(true)
}

export function createDmDraftId(userId: string): string {
  return `draft_dm_${userId}`
}

export async function createScratchpadFromSidebar(page: Page): Promise<void> {
  await switchToAllView(page)
  const addButton = page.getByRole("button", { name: /New scratchpad/i })
  await expect(addButton).toBeVisible({ timeout: 10000 })
  await addButton.click()
  await page.getByRole("menuitem", { name: "New Scratchpad", exact: true }).click()
  await expect(page.locator("[data-slot='empty']")).toBeVisible({ timeout: 10000 })
}

export async function createChannel(
  page: Page,
  channelName: string,
  options?: { switchToAll?: boolean }
): Promise<void> {
  const shouldSwitchToAll = options?.switchToAll ?? true
  await page.getByRole("button", { name: "+ New Channel" }).click()
  await page.getByRole("dialog").getByPlaceholder("channel-name").fill(channelName)
  const createButton = page.getByRole("dialog").getByRole("button", { name: "Create Channel" })
  await expect(createButton).toBeEnabled({ timeout: 15_000 })
  await createButton.click()
  await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 15_000 })
  if (shouldSwitchToAll) {
    await switchToAllView(page)
    await expect(page.getByRole("link", { name: `#${channelName}` })).toBeVisible({ timeout: 15_000 })
  }
}

export async function panesSettled(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.id === "pane-glide")
        .map((animation) => animation.finished.catch(() => undefined))
    )
  )
}

export async function expectPaneFlash(page: Page, paneId: string, act: () => Promise<unknown>): Promise<void> {
  const seen = await page.evaluateHandle((id) => {
    const state = { flashed: false }
    const pane = document.querySelector(`[data-panel-tab="${CSS.escape(id)}"]`)!
    const observer = new MutationObserver(() => {
      if (!pane.classList.contains("pane-flash")) return
      state.flashed = true
      observer.disconnect()
    })
    observer.observe(pane, { attributes: true, attributeFilter: ["class"] })
    return state
  }, paneId)
  await act()
  await expect.poll(() => seen.evaluate((state) => state.flashed)).toBe(true)
}

export function getActivePanel(page: Page): Locator {
  return page.locator("[data-testid='panel'][data-front-panel]")
}

export function getPanelEditor(page: Page): Locator {
  return page.locator(
    "[data-editor-zone='panel']:not([inert] *):not([data-panel-tab]:not([data-front-panel]) *) [contenteditable='true']"
  )
}

export async function sendPanelReply(page: Page, text: string): Promise<void> {
  const panel = getActivePanel(page)
  const editor = getPanelEditor(page)
  const sendButton = panel.getByRole("button", { name: /^(Send|Reply)$/ })

  await expect(editor).toBeVisible({ timeout: 15000 })
  await expect
    .poll(
      async () => {
        await editor.click().catch(() => {})
        await editor.press("ControlOrMeta+a").catch(() => {})
        await page.keyboard.press("Backspace").catch(() => {})
        await page.keyboard.type(text).catch(() => {})

        const editorText = await editor.textContent().catch(() => "")
        const hasText = editorText?.includes(text) ?? false
        const canSend = await sendButton.isEnabled().catch(() => false)
        if (!hasText || !canSend) return false

        return await sendButton
          .click({ timeout: 2000 })
          .then(() => true)
          .catch(() => false)
      },
      { timeout: 20000, intervals: [100, 250, 500, 1000], message: "panel editor should accept and send reply text" }
    )
    .toBe(true)
}

export async function waitForScrollIdle(page: Page, selector: string, frames = 10): Promise<void> {
  const waitId = randomUUID()
  await page.waitForFunction(
    ({ selector, frames, waitId }) => {
      const el = document.querySelector(selector)
      if (!(el instanceof HTMLElement)) return false
      const state = window as unknown as {
        __scrollIdle?: { waitId: string; el: HTMLElement; last: number; frames: number }
      }
      const idle = state.__scrollIdle
      if (idle?.waitId !== waitId || idle.el !== el || idle.last !== el.scrollTop) {
        state.__scrollIdle = { waitId, el, last: el.scrollTop, frames: 0 }
        return false
      }
      idle.frames += 1
      return idle.frames >= frames
    },
    { selector, frames, waitId },
    { polling: "raf", timeout: 10000 }
  )
}

export async function waitForRealThreadPanel(page: Page): Promise<void> {
  const panel = getActivePanel(page)
  const sendButton = panel.getByRole("button", { name: /^(Send|Reply)$/ })
  const retryButton = panel.getByRole("button", { name: "Retry" })

  await expect
    .poll(
      async () => {
        if (await retryButton.isVisible().catch(() => false)) {
          await retryButton.click().catch(() => {})
        }

        const hasDraftIntro = await page
          .getByText(/Start a new thread/)
          .isVisible()
          .catch(() => false)
        const panelId = new URL(page.url()).searchParams.get("panel")
        const isDraftPanel = panelId?.includes("draft:") ?? false
        const hasSendButton = await sendButton.isVisible().catch(() => false)
        const showsDraftTab = (await page.locator("[data-panel-tab^='draft:']:not([inert])").count()) > 0

        return !hasDraftIntro && !isDraftPanel && !showsDraftTab && hasSendButton
      },
      {
        timeout: 30000,
        intervals: [100, 250, 500, 1000],
        message: "the real thread panel should replace the draft panel",
      }
    )
    .toBe(true)
  await expect(sendButton).toBeVisible({ timeout: 15_000 })
}

export async function clickReplyInThread(messageContainer: Locator, timeout = 45000): Promise<void> {
  const replyLink = messageContainer.getByRole("link", { name: "Reply in thread" })
  const retryButton = messageContainer.getByRole("button", { name: "Retry" })

  await expect(messageContainer).toBeVisible({ timeout })
  await expect
    .poll(
      async () => {
        await messageContainer.scrollIntoViewIfNeeded().catch(() => {})
        await messageContainer.hover().catch(() => {})

        if (await retryButton.isVisible().catch(() => false)) {
          await retryButton.click().catch(() => {})
        }

        return await replyLink.isVisible().catch(() => false)
      },
      {
        timeout,
        intervals: [100, 250, 500, 1000],
        message: "should expose the thread-reply action for the target message",
      }
    )
    .toBe(true)

  await replyLink.click({ timeout: 10000 })
}

export async function openMessageActions(row: Locator): Promise<void> {
  await expect(row, "should accept the pointer once its list stops scrolling").not.toHaveCSS("pointer-events", "none")
  await row.hover()
  await row.getByRole("button", { name: "Message actions" }).click()
}

export async function editLastMessageViaArrowUp(page: Page, options?: { scrollTarget?: Locator }): Promise<void> {
  const cancelButton = page.getByRole("button", { name: "Cancel" })
  const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
  const scrollTarget = options?.scrollTarget

  const pressArrowUp = async () => {
    await composer.click().catch(() => {})
    await page.keyboard.press("ArrowUp").catch(() => {})
  }

  await expect(async () => {
    if (!(await cancelButton.isVisible().catch(() => false))) await pressArrowUp()
    await expect(cancelButton).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 30000, intervals: [250, 500, 1000] })

  if (!scrollTarget) return

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      await page.keyboard.press("Escape").catch(() => {})
      await pressArrowUp()
      await expect(cancelButton)
        .toBeVisible({ timeout: 10000 })
        .catch(() => {})
    }
    try {
      await expect(scrollTarget).toBeInViewport({ timeout: 12000 })
      return
    } catch (err) {
      if (attempt === 3) throw err
    }
  }
}

interface EditorShortcutOptions {
  shift?: boolean
  alt?: boolean
}

export async function pressEditorShortcut(
  editor: Locator,
  key: string,
  options: EditorShortcutOptions = {}
): Promise<void> {
  await editor.evaluate(
    (element, { key, options }) => {
      const target = element as HTMLElement
      target.focus()

      const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      const normalizedKey = key.length === 1 ? key.toLowerCase() : key
      const shiftedKey = options.shift && key.length === 1 ? normalizedKey.toUpperCase() : normalizedKey
      const code =
        normalizedKey.length === 1 && /^[a-z]$/i.test(normalizedKey) ? `Key${normalizedKey.toUpperCase()}` : undefined
      const keyCode =
        normalizedKey.length === 1 && /^[a-z]$/i.test(normalizedKey) ? normalizedKey.toUpperCase().charCodeAt(0) : 0

      for (const type of ["keydown", "keyup"] as const) {
        const event = new KeyboardEvent(type, {
          key: shiftedKey,
          code,
          bubbles: true,
          cancelable: true,
          composed: true,
          metaKey: isMac,
          ctrlKey: !isMac,
          shiftKey: !!options.shift,
          altKey: !!options.alt,
        })
        Object.defineProperty(event, "keyCode", { get: () => keyCode })
        Object.defineProperty(event, "which", { get: () => keyCode })
        Object.defineProperty(event, "charCode", { get: () => keyCode })
        target.dispatchEvent(event)
      }
    },
    { key, options }
  )
}

export async function currentAccount(page: Page): Promise<DevLoginUser> {
  const response = await page.request.get("/api/auth/me")
  await expectApiOk(response, "Read the signed-in account")
  return (await response.json()) as DevLoginUser
}

export async function accountStorageKey(page: Page, suffix: string): Promise<string> {
  return `threa:acct:${(await currentAccount(page)).id}:${suffix}`
}

export async function hasCachedBootstrapForAccount(page: Page, workspaceId: string): Promise<boolean> {
  const accountId = (await currentAccount(page)).id
  return page.evaluate(
    async ({ wid, accountId }) => {
      const cache = await caches.open("push-bootstrap")
      const keys = await cache.keys()
      return keys.some((request) => {
        const url = new URL(request.url)
        return url.pathname === `/api/workspaces/${wid}/bootstrap` && url.searchParams.get("account") === accountId
      })
    },
    { wid: workspaceId, accountId }
  )
}

export async function at(target: Locator, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width * x, y: box.y + box.height * y }
}

export async function drag(
  page: Page,
  source: Locator,
  to: { x: number; y: number },
  hovering?: () => Promise<void>
): Promise<void> {
  await source.scrollIntoViewIfNeeded()
  const from = await at(source, 0.5, 0.5)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 12, from.y + 4, { steps: 3 })
  await page.mouse.move(to.x, to.y, { steps: 12 })
  await page.mouse.move(to.x + 1, to.y)
  await page.mouse.move(to.x, to.y)
  await hovering?.()
  await page.mouse.up()
}

export async function createChannelViaApi(
  page: Page,
  workspaceId: string,
  slug: string,
  visibility: "private" | "public" = "private"
): Promise<string> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
    data: { type: "channel", slug, visibility },
  })
  await expectApiOk(response, `Create ${visibility} channel`)
  return ((await response.json()) as { stream: { id: string } }).stream.id
}

export async function createDocViaApi(page: Page, workspaceId: string, hostId?: string): Promise<string> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
    data: { type: "doc", ...(hostId ? { parentStreamId: hostId } : {}) },
  })
  await expectApiOk(response, "Create doc")
  return ((await response.json()) as { stream: { id: string } }).stream.id
}

export async function userIdByEmail(page: Page, workspaceId: string, email: string): Promise<string> {
  const response = await page.request.get(`/api/workspaces/${workspaceId}/bootstrap`)
  await expectApiOk(response, "Get workspace bootstrap")
  const body = (await response.json()) as { data: { users: Array<{ id: string; email: string }> } }
  const user = body.data.users.find((candidate) => candidate.email === email)
  if (!user) throw new Error(`No workspace user for ${email}`)
  return user.id
}

export const pane = (page: Page, id: string): Locator => page.locator(`[data-panel-tab="${id}"]`)

export const docEditor = (page: Page, docId: string): Locator => pane(page, docId).locator(".ProseMirror")

export const anchorRow = (page: Page, docId: string): Locator => page.locator(`a[data-doc-id="${docId}"]`)

export const docChip = (scope: Locator): Locator => scope.locator('[data-type="doc-chip"]')

export async function openChannel(page: Page, workspaceId: string, streamId: string): Promise<void> {
  await page.goto(`/w/${workspaceId}/s/${streamId}`)
  await expect(page.locator(`[data-stream-scroller="${streamId}"]`)).toBeVisible({ timeout: 20000 })
}

export async function joinWorkspace(browser: Browser, workspaceId: string, prefix: string, testId: string) {
  const email = `${prefix}-${testId}@example.com`
  const name = `${prefix} ${testId}`
  const user = await loginInNewContext(browser, email, name)
  await expectApiOk(
    await user.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, { data: { role: "member", name } }),
    `${prefix} joins workspace`
  )
  return { ...user, email, name }
}

export async function devJoinStream(page: Page, workspaceId: string, streamId: string): Promise<void> {
  await sendApiOk(
    () => page.request.post(`/api/dev/workspaces/${workspaceId}/streams/${streamId}/join`),
    "Dev join stream"
  )
}

export async function renameDoc(page: Page, workspaceId: string, docId: string, displayName: string): Promise<void> {
  await expectApiOk(
    await page.request.patch(`/api/workspaces/${workspaceId}/streams/${docId}`, { data: { displayName } }),
    "Rename doc"
  )
}

export async function openComposerFixture(page: Page): Promise<void> {
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: { id: "user_synthetic", email: "synthetic@example.test", name: "Synthetic User" },
    })
  )
  await page.goto("/browser-fixtures/composer.html")
  await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })
}

export function messagePosted(page: Page): Promise<unknown> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/messages") && response.ok()
  )
}
