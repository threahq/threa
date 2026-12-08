import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

/**
 * Tests for agent activity indicator and session card behavior.
 *
 * When a user @mentions a persona in a channel:
 * 1. Agent creates a thread and runs there
 * 2. Session card (started/completed) appears in the thread, NOT the channel
 * 3. Agent response appears in the thread
 *
 * With USE_STUB_COMPANION=true, the agent sends a canned response
 * but the full session lifecycle (create → complete) still fires.
 */

// Stub companion is fast but session lifecycle (create → complete) involves
// multiple async hops (outbox → broadcast → UI). 15s accommodates CI slowness.
const AGENT_COMPLETION_TIMEOUT = 30_000

test.describe("Agent Activity", () => {
  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "agent-activity")
  })

  function getWorkspaceAndStreamIds(page: import("@playwright/test").Page) {
    const match = page.url().match(/\/w\/([^/]+)\/s\/([^/?]+)/)
    if (!match) {
      throw new Error(`Could not determine workspace/stream from URL: ${page.url()}`)
    }
    return { workspaceId: match[1], streamId: match[2] }
  }

  async function waitForThreadId(page: import("@playwright/test").Page, messageText: string) {
    const { workspaceId, streamId } = getWorkspaceAndStreamIds(page)
    const deadline = Date.now() + AGENT_COMPLETION_TIMEOUT

    while (Date.now() < deadline) {
      const bootstrapRes = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/bootstrap`)
      if (bootstrapRes.ok()) {
        const { data } = (await bootstrapRes.json()) as {
          data: {
            events: Array<{
              eventType: string
              payload?: {
                contentMarkdown?: string
                threadId?: string
                replyCount?: number
              }
            }>
          }
        }

        const triggerEvent = data.events.find(
          (event) => event.eventType === "message_created" && event.payload?.contentMarkdown?.includes(messageText)
        )

        if (triggerEvent?.payload?.threadId && (triggerEvent.payload.replyCount ?? 0) > 0) {
          return { workspaceId, streamId, threadId: triggerEvent.payload.threadId }
        }
      }

      await page.waitForTimeout(500)
    }

    throw new Error(`Timed out waiting for thread creation for message: ${messageText}`)
  }

  /** Send an @ariadne mention in the current channel editor */
  async function sendMention(page: import("@playwright/test").Page, message: string) {
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    await page.keyboard.type("@ariadne")
    await expect(page.getByRole("option")).toBeVisible({ timeout: 3000 })
    await page.keyboard.press("Enter")
    await expect(editor.locator('span[data-type="mention"][data-slug="ariadne"]')).toBeVisible()
    await page.keyboard.type(` ${message}`)
    await page.keyboard.press("Meta+Enter")
    await expect(page.getByRole("main").locator(".message-item").filter({ hasText: message }).first()).toBeVisible({
      timeout: 5000,
    })
  }

  test("should show session card in thread, not in channel", async ({ page }) => {
    const testId = Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    const channelName = `sess-card-${testId}`
    await createChannel(page, channelName)

    await sendMention(page, "do your thing")

    // Wait for agent to complete
    const { workspaceId, streamId, threadId } = await waitForThreadId(page, "do your thing")

    // Session card should NOT be visible in the channel view
    await expect(page.getByText("Session complete")).not.toBeVisible({ timeout: 2000 })

    // Open thread
    await page.goto(`/w/${workspaceId}/s/${streamId}?panel=${threadId}`)

    // Session card SHOULD be visible in the thread
    await expect(page.getByText("Session complete")).toBeVisible({ timeout: 10000 })
  })
})
