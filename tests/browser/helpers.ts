import {
  expect,
  test,
  type Page,
  type Browser,
  type BrowserContext,
  type APIResponse,
  type Locator,
} from "@playwright/test"

/**
 * Shared helpers for browser E2E tests.
 *
 * Every test creates a unique user + workspace for full isolation,
 * enabling parallel execution across workers without DB conflicts.
 */

/**
 * Assert API requests succeed with actionable error details.
 */
export async function expectApiOk(response: APIResponse, action: string): Promise<void> {
  if (response.ok()) {
    return
  }

  const body = await response.text().catch(() => "<failed to read response body>")
  throw new Error(`${action} failed: ${response.status()} ${response.statusText()} - ${body}`)
}

/**
 * Retries Wrangler's restart 503. Write callbacks need a stable idempotency key:
 * a lost response does not prove the server skipped the write.
 */
export async function sendApiOk(send: () => Promise<APIResponse>, action: string): Promise<APIResponse> {
  for (let attempt = 1; ; attempt++) {
    const response = await send()
    if (attempt < 5 && response.status() === 503 && (await response.text()).includes("restarted mid-request")) continue
    await expectApiOk(response, action)
    return response
  }
}

/** Sets a feature flag for one workspace through the backend internal API, replacing its other flag overrides. */
export async function enrollWorkspaceFlag(page: Page, workspaceId: string, flag: string, value = "on"): Promise<void> {
  await setFlagOverride(page, workspaceId, "workspace", workspaceId, flag, value)
}

/** Sets a feature flag for the signed-in account within one workspace, replacing its other flag overrides. */
export async function enrollUserFlag(page: Page, workspaceId: string, flag: string, value = "on"): Promise<void> {
  const account = await currentAccount(page)
  await setFlagOverride(page, workspaceId, "user", account.id, flag, value)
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

/** The stub auth user, as `/api/dev/login` returns it. */
export interface DevLoginUser {
  id: string
  email: string
  name: string
}

/**
 * Login using the test-only stub auth API route.
 * Faster and less flaky than driving the UI login form for every test.
 *
 * `intent: "add"` runs the control plane's real add-account sequence: the
 * current session is parked into an alt slot and this one becomes active, so a
 * test can hold two accounts in one browser context without hand-rolling
 * cookies. It is the same `AccountsService.addAndParkActive` call the OAuth
 * callback and the stub login form make.
 */
export async function devLogin(
  page: Page,
  email: string,
  name: string,
  options?: { intent?: "add" }
): Promise<DevLoginUser> {
  const controlPlanePort = process.env.PLAYWRIGHT_CONTROL_PLANE_PORT
  if (!controlPlanePort) throw new Error("Browser login fixture requires PLAYWRIGHT_CONTROL_PLANE_PORT")
  // Fixture login must not depend on Wrangler's reloadable dev proxy.
  const loginResponse = await page.request.post(`http://localhost:${controlPlanePort}/api/dev/login`, {
    data: options?.intent ? { email, name, intent: options.intent } : { email, name },
  })
  await expectApiOk(loginResponse, options?.intent === "add" ? "Stub auth add-account" : "Stub auth login")
  return ((await loginResponse.json()) as { user: DevLoginUser }).user
}

/**
 * Generate a unique test ID combining timestamp and random suffix.
 * Safe for parallel workers that might load at the same millisecond.
 */
export function generateTestId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
}

/**
 * Runs the app in `context` on IndexedDB, as a browser that cannot reach OPFS does, for specs that read,
 * seed or hold IndexedDB's stores directly: SQLite storage keeps them in OPFS instead.
 */
export async function runOnIndexedDb(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(StorageManager.prototype, "getDirectory", { value: undefined, configurable: true })
  })
}

/**
 * Login as a new unique user and create a workspace.
 * Uses test-only API routes for speed; equivalent auth + workspace state
 * is created without UI form interactions.
 */
export async function loginAndCreateWorkspace(
  page: Page,
  prefix: string
): Promise<{ testId: string; email: string; name: string; workspaceName: string }> {
  const startedAt = Date.now()
  const { workspaceId, ...metadata } = await loginAndCreateWorkspaceViaApi(page, prefix)
  await page.goto(`/w/${workspaceId}`)
  // Ready means the empty-state action rendered, which needs the workspace's stream list; the
  // budget is capped by the time this setup has left, minus a reserve for the body, so a slow
  // bootstrap can never consume the spec's whole budget.
  const limit = test.info().timeout
  // 0 is Playwright's "no limit" (--debug), where there is no budget to reserve from.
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
  // Fixture creation must not be repeated after an ambiguous Wrangler restart.
  // The user-journey spec covers workspace creation through the router.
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

/**
 * Pin the type-based ("All") sidebar layout for a workspace+viewer.
 *
 * The product default is the "Smart" preset (urgency buckets: Important / Recent
 * / Everything Else), where a brand-new channel with no activity lands
 * in the collapsed "Everything Else" bucket and isn't visible in the sidebar.
 * The E2E suite navigates via the always-open Channels / Scratchpads / DMs
 * sections, so it pins the deterministic All preset at setup. Smart-bucket
 * resolution has its own unit coverage (`resolve-sections.node.test.ts`).
 *
 * Body mirrors `ALL_SIDEBAR_CONFIG` in `@threahq/types` (not importable from the
 * repo-root test runtime); `quickLinks` is omitted because the PATCH schema
 * defaults + normalizes it to the full set. The backend Zod schema rejects any
 * drift loudly, so a stale literal fails fast rather than silently.
 */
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

/**
 * Switch a workspace+viewer back to the product-default "Smart" preset
 * (urgency buckets) and reload so the sidebar repaints from it.
 *
 * The suite pins the deterministic All preset by default (see
 * {@link setAllSidebarPreset}), but the All preset's sections are by stream
 * *type* (Channels / Scratchpads / DMs) and so never include threads. Threads
 * only surface in the Smart preset's urgency buckets, so tests that assert on a
 * sidebar thread entry must opt back into Smart. Body mirrors
 * `SMART_SIDEBAR_CONFIG` in `@threahq/types` (not importable from the repo-root
 * test runtime); the backend Zod schema rejects drift loudly.
 */
export async function setSmartSidebarPreset(page: Page): Promise<void> {
  await sendApiOk(
    () =>
      page.request.patch(`/api/workspaces/${workspaceIdFromUrl(page)}/sidebar-config`, {
        data: {
          basePreset: "smart",
          sections: [
            { id: "important", spec: { kind: "smart", bucket: "important" } },
            { id: "recent", spec: { kind: "smart", bucket: "recent" } },
            { id: "other", spec: { kind: "smart", bucket: "other" } },
          ],
        },
      }),
    "Set Smart sidebar preset"
  )
  await page.reload()
}

/**
 * Expand every collapsed sidebar section so stream items in any urgency bucket
 * render. Section headers are buttons exposing `aria-expanded`; a collapsed
 * bucket (e.g. "Everything Else") unmounts its items, so a test that needs an
 * item which may have landed in a collapsed bucket expands them all first.
 */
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

/**
 * Opens the phone sidebar; a no-op while it shows. The sidebar's own toggle sits
 * off-canvas inside it, and the page header's toggle mounts a beat after the
 * page, so this waits for the header's rather than scanning both once.
 */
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

/** Extract the workspace id from the current `/w/:workspaceId/...` URL. */
export function workspaceIdFromUrl(page: Page): string {
  const match = page.url().match(/\/w\/([^/?]+)/)
  if (!match) throw new Error(`Could not extract workspaceId from URL: ${page.url()}`)
  return match[1]
}

/**
 * Login as a new user in a separate browser context.
 * Uses test-only API route so tests can navigate directly to target pages.
 */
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

/**
 * Ensure the sidebar shows the type-based Channels/Scratchpads/DMs sections.
 *
 * The old Smart/All view toggle is gone — the layout is now driven by the
 * persisted sidebar config (see {@link setAllSidebarPreset}). Workspaces created
 * via {@link loginAndCreateWorkspace} already pin the All preset, so for the
 * creator this is a cheap wait once any stream exists. A second user context
 * that joined a workspace mid-test is still on the default Smart preset, so we
 * persist the All preset for that viewer and reload to repaint from it.
 */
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

/**
 * Wait for a workspace to be provisioned on the regional backend.
 * After the control-plane creates a workspace, the outbox asynchronously
 * provisions it in the regional backend. Poll until a workspace-scoped
 * request succeeds (the router resolves the region and the backend has data).
 */
export async function waitForWorkspaceProvisioned(page: Page, workspaceId: string): Promise<void> {
  await expect
    .poll(async () => (await page.request.get(`/api/workspaces/${workspaceId}`)).ok(), {
      message: `Workspace ${workspaceId} not provisioned on regional backend within timeout`,
      timeout: 10000,
      intervals: [100, 200, 500, 1000],
    })
    .toBe(true)
}

/**
 * Mirrors the frontend's createDmDraftId so E2E tests reference the same route shape
 * without duplicating the raw string literal at call sites.
 */
export function createDmDraftId(userId: string): string {
  return `draft_dm_${userId}`
}

/**
 * Create a new scratchpad from the sidebar when the workspace already has streams.
 *
 * The big "+ New Scratchpad" button only renders in the empty state (a brand-new
 * workspace with no streams). Once any stream exists, the Scratchpads section header
 * exposes a "New scratchpad…" menu trigger whose dropdown carries the New Scratchpad /
 * Quick Note / Encrypted Scratchpad actions — so tests that already created a channel
 * must go through the menu, not the empty-state button.
 */
export async function createScratchpadFromSidebar(page: Page): Promise<void> {
  await switchToAllView(page)
  const addButton = page.getByRole("button", { name: /New scratchpad/i })
  await expect(addButton).toBeVisible({ timeout: 10000 })
  await addButton.click()
  await page.getByRole("menuitem", { name: "New Scratchpad", exact: true }).click()
  await expect(page.getByText(/Type a message|No messages yet|Start a conversation/).first()).toBeVisible({
    timeout: 10000,
  })
}

/**
 * Create a channel via the create channel modal and wait for it to load.
 * By default switches to "All" view after creation so the channel appears in sidebar.
 */
export async function createChannel(
  page: Page,
  channelName: string,
  options?: { switchToAll?: boolean }
): Promise<void> {
  const shouldSwitchToAll = options?.switchToAll ?? true
  await page.getByRole("button", { name: "+ New Channel" }).click()
  await page.getByRole("dialog").getByPlaceholder("channel-name").fill(channelName)
  const createButton = page.getByRole("dialog").getByRole("button", { name: "Create Channel" })
  await expect(createButton).toBeEnabled({ timeout: 5000 })
  await createButton.click()
  await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 5000 })
  if (shouldSwitchToAll) {
    await switchToAllView(page)
    await expect(page.getByRole("link", { name: `#${channelName}` })).toBeVisible({ timeout: 5000 })
  }
}

/**
 * Resolves once the panes have stopped gliding into a new arrangement. A box
 * read before then is a pane mid-move, which still overlaps its neighbour.
 */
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

/**
 * Runs `act` and expects it to flash the pane. The flash is a 0.7s class that can start and end between two
 * polls of `toHaveClass` on a slow runner, so an observer installed before `act` records it instead.
 */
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

/**
 * The panel pane in front: the one last opened or used. Tabs behind it stay
 * mounted but inert, and a split shows panes beside it, so text in those still
 * matches locators scoped only to the panel.
 */
export function getActivePanel(page: Page): Locator {
  return page.locator("[data-testid='panel'][data-front-panel]")
}

/**
 * Return the composer of the panel pane in front, or of the panel the aside holds.
 */
export function getPanelEditor(page: Page): Locator {
  return page.locator(
    "[data-editor-zone='panel']:not([inert] *):not([data-panel-tab]:not([data-front-panel]) *) [contenteditable='true']"
  )
}

/**
 * Send a reply through the currently visible thread panel composer.
 */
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

/**
 * Wait for a draft thread panel to settle into a real thread panel, retrying a
 * transient failed send if the UI exposes the Retry action while under load.
 */
export async function waitForRealThreadPanel(page: Page): Promise<void> {
  const panel = getActivePanel(page)
  const sendButton = panel.getByRole("button", { name: /^(Send|Reply)$/ })
  const retryButton = panel.getByRole("button", { name: "Retry" })
  const deadline = Date.now() + 30000

  while (Date.now() < deadline) {
    if (await retryButton.isVisible().catch(() => false)) {
      await retryButton.click()
      await page.waitForTimeout(250)
    }

    const hasDraftIntro = await page
      .getByText(/Start a new thread/)
      .isVisible()
      .catch(() => false)
    // URLSearchParams.toString() encodes the `:` in "draft:streamId:msgId" as
    // %3A, so read the decoded value via searchParams rather than matching the
    // raw URL with a regex.
    const panelId = new URL(page.url()).searchParams.get("panel")
    const isDraftPanel = panelId?.includes("draft:") ?? false
    const hasSendButton = await sendButton.isVisible().catch(() => false)
    // The URL moves to the real thread a render before the panel does: a tab
    // pane still keyed to the draft means links on screen still point at it.
    const showsDraftTab = (await page.locator("[data-panel-tab^='draft:']:not([inert])").count()) > 0

    if (!hasDraftIntro && !isDraftPanel && !showsDraftTab && hasSendButton) {
      return
    }

    await page.waitForTimeout(250)
  }

  await expect(page.getByText(/Start a new thread/)).not.toBeVisible({ timeout: 5000 })
  await expect
    .poll(() => new URL(page.url()).searchParams.get("panel")?.includes("draft:") ?? false, { timeout: 5000 })
    .toBe(false)
  await expect(sendButton).toBeVisible({ timeout: 5000 })
}

/**
 * Open the thread-reply action for a message, retrying if the row exposes a
 * transient failed-send state before the reply affordance appears.
 */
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
          await retryButton.click()
          await messageContainer.page().waitForTimeout(250)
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

/**
 * Press ArrowUp in the empty main composer to open the last own message in
 * inline edit mode, re-issuing the keypress until the edit form appears.
 *
 * A single ArrowUp can lose the race under CI contention: the in-app trigger
 * gives up its short (~1.2s) "scroll the off-screen target into view, then
 * retry" window before the registry mounts the row. A real user just presses
 * ArrowUp again, which re-runs the trigger against the now-mounted row, so the
 * test does the same. The "does nothing" guard tests still assert Cancel never
 * appears, so this cannot mask a genuinely broken trigger.
 *
 * Pass `scrollTarget` for the off-screen case to also require that message to
 * land in the viewport. The scroll runs on a virtualized list still measuring
 * under load and can stall outright; each attempt gets a full undisturbed
 * settle window before a re-trigger, never an interrupt mid-scroll.
 */
export async function editLastMessageViaArrowUp(page: Page, options?: { scrollTarget?: Locator }): Promise<void> {
  const cancelButton = page.getByRole("button", { name: "Cancel" })
  // When edit is closed there is exactly one editor in the main zone (the
  // composer); when it is open the composer is still the last one in DOM order
  // (the inline edit form renders earlier, up in the timeline).
  const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
  const scrollTarget = options?.scrollTarget

  const pressArrowUp = async () => {
    await composer.click().catch(() => {})
    await page.keyboard.press("ArrowUp").catch(() => {})
  }

  // Open the inline edit form, re-issuing ArrowUp until it appears.
  await expect(async () => {
    if (!(await cancelButton.isVisible().catch(() => false))) await pressArrowUp()
    await expect(cancelButton).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 30000, intervals: [250, 500, 1000] })

  if (!scrollTarget) return

  // Give the in-app scroll-to-edit a full, undisturbed window to settle. Only if
  // it stalls outright (edit open, row never lands in view) do we re-run it by
  // closing + reopening the edit — never mid-scroll, which would abort a scroll
  // that was about to land (the mistake that makes the obvious poll oscillate).
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      await page.keyboard.press("Escape").catch(() => {})
      await pressArrowUp()
      await expect(cancelButton)
        .toBeVisible({ timeout: 5000 })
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

/**
 * Dispatch a formatting shortcut directly on the contenteditable surface.
 *
 * Headless Chromium can consume browser-reserved Cmd/Ctrl accelerators before they
 * reach the app, so editor shortcut tests should target the editor DOM node itself.
 */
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

/**
 * Select all editor contents directly in the DOM selection.
 */
export async function selectAllEditorContent(editor: Locator): Promise<void> {
  await editor.evaluate((element) => {
    const target = element as HTMLElement
    const selection = target.ownerDocument.getSelection()
    if (!selection) {
      throw new Error("Editor selection is unavailable")
    }

    target.focus()
    const range = target.ownerDocument.createRange()
    range.selectNodeContents(target)
    selection.removeAllRanges()
    selection.addRange(range)
  })
}

/** Clicks a main composer toolbar button, opening "Formatting" first when a narrow composer collapses it. */
export async function clickComposerToolbarButton(page: Page, name: string): Promise<void> {
  const button = page.getByRole("main").getByRole("button", { name, exact: true })
  if (!(await button.isVisible())) {
    await page.getByRole("main").getByRole("button", { name: "Formatting", exact: true }).click()
  }
  await button.click()
}

/** The account the browser is signed in as. */
export async function currentAccount(page: Page): Promise<DevLoginUser> {
  const response = await page.request.get("/api/auth/me")
  await expectApiOk(response, "Read the signed-in account")
  return (await response.json()) as DevLoginUser
}

/**
 * The signed-in account's key for account-owned `localStorage`, mirroring
 * `apps/frontend/src/lib/account-storage.ts`. A bare key is a record no account
 * can reach, so a test that seeds one proves nothing.
 */
export async function accountStorageKey(page: Page, suffix: string): Promise<string> {
  return `threa:acct:${(await currentAccount(page)).id}:${suffix}`
}

/**
 * Whether the service worker holds a bootstrap snapshot **for the signed-in
 * account**. The push-bootstrap cache is keyed by owner as well as URL, so a
 * bare-URL lookup finds nothing and a match on any entry would pass even when
 * the snapshot belongs to somebody else.
 */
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

/** A point inside `target`, as shares of its width and height. */
export async function at(target: Locator, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width * x, y: box.y + box.height * y }
}

/** Drags `source` to `to` with the mouse; `hovering` runs while it is held there. */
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
  // Chromium coalesces emulated dragovers and can drop the last; a nudge lands one where the pointer rests.
  await page.mouse.move(to.x + 1, to.y)
  await page.mouse.move(to.x, to.y)
  await hovering?.()
  await page.mouse.up()
}

/** Creates a channel through the API and returns its stream id. */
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

/** Creates a doc under a host, or standalone, through the API and returns its stream id. */
export async function createDocViaApi(page: Page, workspaceId: string, hostId?: string): Promise<string> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
    data: { type: "doc", ...(hostId ? { parentStreamId: hostId } : {}) },
  })
  await expectApiOk(response, "Create doc")
  return ((await response.json()) as { stream: { id: string } }).stream.id
}

/** The workspace user id behind an email, read from the bootstrap payload. */
export async function userIdByEmail(page: Page, workspaceId: string, email: string): Promise<string> {
  const response = await page.request.get(`/api/workspaces/${workspaceId}/bootstrap`)
  await expectApiOk(response, "Get workspace bootstrap")
  const body = (await response.json()) as { data: { users: Array<{ id: string; email: string }> } }
  const user = body.data.users.find((candidate) => candidate.email === email)
  if (!user) throw new Error(`No workspace user for ${email}`)
  return user.id
}

/** A panel by its tab id; a doc's pane is keyed by the doc's stream id. */
export const pane = (page: Page, id: string): Locator => page.locator(`[data-panel-tab="${id}"]`)

export const docEditor = (page: Page, docId: string): Locator => pane(page, docId).locator(".ProseMirror")

/** The doc's row in its host channel's timeline. */
export const anchorRow = (page: Page, docId: string): Locator => page.locator(`a[data-doc-id="${docId}"]`)

export const docChip = (scope: Locator): Locator => scope.locator('[data-type="doc-chip"]')

export async function openChannel(page: Page, workspaceId: string, streamId: string): Promise<void> {
  await page.goto(`/w/${workspaceId}/s/${streamId}`)
  await expect(page.locator(`[data-stream-scroller="${streamId}"]`)).toBeVisible({ timeout: 20000 })
}

/** A new member of the workspace in its own browser context. */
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

/** Adds the signed-in account to a stream through the dev stub route. Joining is idempotent, so a Wrangler restart is safe to retry. */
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
  await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 5000 })
}
