import { test, expect, type Page } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

/**
 * The effect surfaces, asserted in a real browser.
 *
 * These are the claims jsdom cannot judge, and every one of them shipped broken
 * at least once before a screenshot caught it: the grid had no icons, a long
 * diff clipped the label, and a viewport-keyed breakpoint gave a narrow board
 * card two columns that truncated every value in it. jsdom has no layout engine
 * and cannot evaluate a container query, so a unit test can only check that a
 * class name is present — never that the result is legible.
 *
 * The stub companion (`USE_STUB_COMPANION=true`) writes one tool step carrying
 * effects, so this exercises the real path — step column → collectSessionEffects
 * → lifecycle payload → grid — with no model call.
 */

const SESSION_TIMEOUT = 45_000
const MENTION_TEXT = "please do the thing"

/** The grid, once the session card has settled. */
function effectGrid(page: Page) {
  return page.locator(".effect-grid").first()
}

/**
 * A scratchpad runs the companion on every message, so this needs no mention
 * and no thread — the session card lands in the timeline the message was sent
 * to, which is the surface under test.
 */
async function runCompanionTurn(page: Page) {
  await createChannel(page, `effects-${Date.now()}`)

  // A mention is the path this suite already drives reliably. The agent runs in
  // a thread, so the session card — and the grid under it — renders in the
  // thread panel, which is one of the three surfaces that mounts it.
  const editor = page.locator("[contenteditable='true']")
  await editor.click()
  await page.keyboard.type("@ariadne")
  await expect(page.getByRole("option")).toBeVisible({ timeout: 5000 })
  await page.keyboard.press("Enter")
  await expect(editor.locator('span[data-type="mention"][data-slug="ariadne"]')).toBeVisible()
  await page.keyboard.type(` ${MENTION_TEXT}`)
  await page.keyboard.press("Meta+Enter")

  const { workspaceId, streamId, threadId } = await waitForThread(page, MENTION_TEXT)
  await page.goto(`/w/${workspaceId}/s/${streamId}?panel=${threadId}`)
  await expect(page.getByTestId("panel").getByText(/Session complete/)).toBeVisible({ timeout: SESSION_TIMEOUT })
  await expect(effectGrid(page)).toBeVisible({ timeout: SESSION_TIMEOUT })
  return { workspaceId, streamId, threadId }
}

/**
 * Poll the channel bootstrap until the agent has opened its thread. The thread
 * id hangs off the TRIGGER MESSAGE's payload, not off a session event — same
 * shape agent-activity.spec.ts uses.
 */
async function waitForThread(page: Page, messageText: string) {
  const match = page.url().match(/\/w\/([^/]+)\/s\/([^/?]+)/)
  if (!match) throw new Error(`no workspace/stream in URL: ${page.url()}`)
  const [, workspaceId, streamId] = match
  const deadline = Date.now() + SESSION_TIMEOUT

  while (Date.now() < deadline) {
    const res = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/bootstrap`)
    if (res.ok()) {
      const { data } = (await res.json()) as {
        data: {
          events: Array<{
            eventType: string
            payload?: { contentMarkdown?: string; threadId?: string; replyCount?: number }
          }>
        }
      }
      const trigger = data.events.find(
        (e) => e.eventType === "message_created" && e.payload?.contentMarkdown?.includes(messageText)
      )
      if (trigger?.payload?.threadId && (trigger.payload.replyCount ?? 0) > 0) {
        return { workspaceId, streamId, threadId: trigger.payload.threadId }
      }
    }
    await page.waitForTimeout(500)
  }
  throw new Error(`agent never opened a thread for: ${messageText}`)
}

test.describe("agent effect surfaces", () => {
  // Each case drives a full mention → thread → session-complete round trip
  // before it can look at anything, which does not fit the default budget.
  test.describe.configure({ timeout: 120_000 })

  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "agent-effects")
  })

  // A memo has to open ON TOP of the stream, not navigate to the memory
  // explorer — the rule `memo-captured-event.tsx` already follows. Route and
  // stacking are both things only a real browser can settle.
  test("a memo effect opens over the stream instead of navigating away", async ({ page }) => {
    const { workspaceId, streamId, threadId } = await runCompanionTurn(page)

    await effectGrid(page)
      .getByRole("button", { name: /User test run/ })
      .click()

    const dialog = page.getByRole("dialog").first()
    await expect(dialog).toBeVisible()
    // Pressing the thread's pane makes it the route's stream; the panes on show stay as they were.
    expect(page.url()).toBe(new URL(`/w/${workspaceId}/s/${threadId}?panel=${streamId}-${threadId}`, page.url()).href)

    // On top of the timeline, not tucked behind it.
    const overTimeline = await dialog.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return el.contains(hit)
    })
    expect(overTimeline).toBe(true)
  })

  // A follow-up has no route anywhere in the app, so its row must be inert
  // rather than a link that goes nowhere.
  test("a routeless effect renders inert while a routed one links", async ({ page }) => {
    await runCompanionTurn(page)

    await expect(effectGrid(page).getByRole("link", { name: /Plan out how to set up/ })).toBeVisible()
    await expect(effectGrid(page).getByRole("link", { name: /Check in on how things/ })).toHaveCount(0)
    await expect(effectGrid(page).getByText(/Check in on how things/)).toBeVisible()
  })
})
