import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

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
    let found: { workspaceId: string; streamId: string; threadId: string } | null = null

    await expect
      .poll(
        async () => {
          const bootstrapRes = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/bootstrap`)
          if (!bootstrapRes.ok()) return false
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
            found = { workspaceId, streamId, threadId: triggerEvent.payload.threadId }
            return true
          }
          return false
        },
        {
          timeout: AGENT_COMPLETION_TIMEOUT,
          intervals: [250, 500, 1000],
          message: `Timed out waiting for thread creation for message: ${messageText}`,
        }
      )
      .toBe(true)

    const result = found as { workspaceId: string; streamId: string; threadId: string } | null
    if (!result) throw new Error(`Timed out waiting for thread creation for message: ${messageText}`)
    return result
  }

  async function sendMention(page: import("@playwright/test").Page, message: string) {
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    await page.keyboard.type("@ariadne")
    await expect(page.getByRole("option")).toBeVisible({ timeout: 15_000 })
    await page.keyboard.press("Enter")
    await expect(editor.locator('span[data-type="mention"][data-slug="ariadne"]')).toBeVisible()
    await page.keyboard.type(` ${message}`)
    await page.keyboard.press("Meta+Enter")
    await expect(page.getByRole("main").locator(".message-item").filter({ hasText: message }).first()).toBeVisible({
      timeout: 15_000,
    })
  }

  test("should show session card in thread, not in channel", async ({ page }) => {
    const testId = Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    const channelName = `sess-card-${testId}`
    await createChannel(page, channelName)

    await sendMention(page, "do your thing")

    const { workspaceId, streamId, threadId } = await waitForThreadId(page, "do your thing")

    await expect(page.getByText("Session complete")).not.toBeVisible({ timeout: 15_000 })

    await page.goto(`/w/${workspaceId}/s/${streamId}?panel=${threadId}`)

    await expect(page.getByText("Session complete")).toBeVisible({ timeout: 10000 })
  })
})
