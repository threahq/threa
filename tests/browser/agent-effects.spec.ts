import { test, expect, type Page } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

const SESSION_TIMEOUT = 45_000
const MENTION_TEXT = "please do the thing"

function effectGrid(page: Page) {
  return page.locator(".effect-grid").first()
}

async function runCompanionTurn(page: Page) {
  await createChannel(page, `effects-${Date.now()}`)

  const editor = page.locator("[contenteditable='true']")
  await editor.click()
  await page.keyboard.type("@ariadne")
  await expect(page.getByRole("option")).toBeVisible({ timeout: 15_000 })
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

async function waitForThread(page: Page, messageText: string) {
  const match = page.url().match(/\/w\/([^/]+)\/s\/([^/?]+)/)
  if (!match) throw new Error(`no workspace/stream in URL: ${page.url()}`)
  const [, workspaceId, streamId] = match
  let found: { workspaceId: string; streamId: string; threadId: string } | null = null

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
          found = { workspaceId, streamId, threadId: trigger.payload.threadId }
          return true
        }
        return false
      },
      {
        timeout: SESSION_TIMEOUT,
        intervals: [250, 500, 1000],
        message: `agent never opened a thread for: ${messageText}`,
      }
    )
    .toBe(true)

  const result = found as { workspaceId: string; streamId: string; threadId: string } | null
  if (!result) throw new Error(`agent never opened a thread for: ${messageText}`)
  return result
}

test.describe("agent effect surfaces", () => {
  test.describe.configure({ timeout: 120_000 })

  test.beforeEach(async ({ page }) => {
    await loginAndCreateWorkspace(page, "agent-effects")
  })

  test("a memo effect opens over the stream instead of navigating away", async ({ page }) => {
    const { workspaceId, streamId, threadId } = await runCompanionTurn(page)

    await effectGrid(page)
      .getByRole("button", { name: /User test run/ })
      .click()

    const dialog = page.getByRole("dialog").first()
    await expect(dialog).toBeVisible()
    expect(page.url()).toBe(new URL(`/w/${workspaceId}/s/${threadId}?panel=${streamId}-${threadId}`, page.url()).href)

    const overTimeline = await dialog.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return el.contains(hit)
    })
    expect(overTimeline).toBe(true)
  })

  test("a routeless effect renders inert while a routed one links", async ({ page }) => {
    await runCompanionTurn(page)

    await expect(effectGrid(page).getByRole("link", { name: /Plan out how to set up/ })).toBeVisible()
    await expect(effectGrid(page).getByRole("link", { name: /Check in on how things/ })).toHaveCount(0)
    await expect(effectGrid(page).getByText(/Check in on how things/)).toBeVisible()
  })
})
