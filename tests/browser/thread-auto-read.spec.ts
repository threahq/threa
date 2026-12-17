import { test, expect, type Page } from "@playwright/test"
import {
  clickReplyInThread,
  createChannel,
  expectApiOk,
  loginAndCreateWorkspace,
  loginInNewContext,
  sendPanelReply,
} from "./helpers"

test.describe.configure({ timeout: 120_000 })

const AGENT_COMPLETION_TIMEOUT = 30_000

function extractIds(page: Page): { workspaceId: string; streamId: string } {
  const url = page.url()
  const workspaceMatch = url.match(/\/w\/([^/]+)/)
  const streamMatch = url.match(/\/s\/([^/?]+)/)
  if (!workspaceMatch || !streamMatch) throw new Error(`Could not extract IDs from URL: ${url}`)
  return { workspaceId: workspaceMatch[1], streamId: streamMatch[1] }
}

async function serverUnreadCount(page: Page, workspaceId: string, streamId: string): Promise<number> {
  const res = await page.request.get(`/api/workspaces/${workspaceId}/bootstrap`)
  await expectApiOk(res, "Workspace bootstrap")
  const body = (await res.json()) as { data?: { unreadCounts?: Record<string, number> } }
  const counts = body.data?.unreadCounts
  if (!counts) throw new Error(`Bootstrap response missing unreadCounts; keys: ${Object.keys(body).join(",")}`)
  return counts[streamId] ?? 0
}

async function waitForThreadId(page: Page, workspaceId: string, streamId: string, messageText: string) {
  let found: string | null = null
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/bootstrap`)
        if (!res.ok()) return false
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
          found = trigger.payload.threadId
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
  const threadId = found as string | null
  if (!threadId) throw new Error(`Timed out waiting for thread creation for message: ${messageText}`)
  return threadId
}

async function expectThreadRead(page: Page, workspaceId: string, threadId: string) {
  await expect
    .poll(() => serverUnreadCount(page, workspaceId, threadId), {
      timeout: 15000,
      message: "thread should auto-read",
    })
    .toBe(0)
}

test.describe("Thread auto-read", () => {
  test("human reply thread auto-reads when opened as a page", async ({ page, browser }) => {
    const { testId } = await loginAndCreateWorkspace(page, "thread-autoread")
    await createChannel(page, `tar-human-${testId}`)
    const { workspaceId, streamId } = extractIds(page)
    const editor = page.locator("[contenteditable='true']")
    await editor.click()
    await page.keyboard.type(`parent ${testId}`)
    await page.keyboard.press("Meta+Enter")
    const row = page
      .getByRole("main")
      .locator(".message-item")
      .filter({ hasText: `parent ${testId}` })
      .first()
    await expect(row).toBeVisible({ timeout: 15_000 })
    await clickReplyInThread(row)
    await expect(page.getByText(/Start a new thread/)).toBeVisible({ timeout: 15_000 })
    await sendPanelReply(page, `owner reply ${testId}`)
    await expect(page.getByTestId("panel").getByText(`owner reply ${testId}`)).toBeVisible({ timeout: 10000 })
    const threadId = await waitForThreadId(page, workspaceId, streamId, `parent ${testId}`)
    await page.goto(`/w/${workspaceId}/drafts`)

    const other = await loginInNewContext(browser, `tar-b-${testId}@example.com`, `TAR B ${testId}`)
    await expectApiOk(
      await other.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
        data: { role: "member", name: `TAR B ${testId}` },
      }),
      "join workspace"
    )
    await expectApiOk(
      await other.page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`, { data: {} }),
      "join channel"
    )
    await expect
      .poll(
        async () =>
          (
            await other.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
              data: { streamId: threadId, content: `other reply ${testId}` },
            })
          ).status(),
        { timeout: 10000 }
      )
      .toBe(201)
    await expect
      .poll(() => serverUnreadCount(page, workspaceId, threadId), { timeout: 10000 })
      .toBeGreaterThanOrEqual(1)

    await page.goto(`/w/${workspaceId}/s/${threadId}`)
    await expect(page.getByRole("main").getByText(`other reply ${testId}`)).toBeVisible({ timeout: 10000 })
    await expectThreadRead(page, workspaceId, threadId)
  })
})
