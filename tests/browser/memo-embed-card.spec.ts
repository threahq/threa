import { test, expect, type Page } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace, runOnIndexedDb } from "./helpers"

const LOAD_TIMEOUT = 30_000
const MEMO_ID = "memo_01CARDSUMMARY"

const SUMMARY = {
  memoId: MEMO_ID,
  title: "Switched the workspace theme to light and the timezone to Europe/Stockholm",
  knowledgeType: "decision",
  memoType: "conversation",
  tags: ["settings", "preferences"],
  updatedAt: "2026-07-30T10:00:00.000Z",
}

function memoCards(page: Page) {
  return page.locator('[data-type="memo-embed"]')
}

async function stampSummaryOntoBootstrap(page: Page) {
  await page.route("**/api/workspaces/*/streams/*/bootstrap*", async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as {
      data?: { events?: Array<{ eventType: string; payload?: Record<string, unknown> }> }
    }
    for (const event of body.data?.events ?? []) {
      if (event.eventType !== "message_created") continue
      const markdown = event.payload?.contentMarkdown
      if (typeof markdown === "string" && markdown.includes(MEMO_ID)) {
        event.payload = { ...event.payload, memoEmbeds: [SUMMARY] }
      }
    }
    await route.fulfill({ response, body: JSON.stringify(body), contentType: "application/json" })
  })
}

async function dropClientCache(page: Page) {
  const cached = await page.evaluate(async () =>
    (await indexedDB.databases()).map((entry) => entry.name).filter((name): name is string => !!name)
  )
  await page.addInitScript((names: string[]) => {
    for (const name of names) indexedDB.deleteDatabase(name)
  }, cached)
}

test.describe("memo embed card", () => {
  test.describe.configure({ timeout: 120_000 })
  test.beforeEach(({ context }) => runOnIndexedDb(context))

  test("renders the memo's content on first paint and never moves after it", async ({ page }) => {
    await loginAndCreateWorkspace(page, "memo-card")
    await createChannel(page, `memo-card-${Date.now()}`)

    const match = page.url().match(/\/w\/([^/]+)\/s\/([^/?]+)/)
    if (!match) throw new Error(`no workspace/stream in URL: ${page.url()}`)
    const [, workspaceId, streamId] = match

    const sendRes = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
      data: { streamId, content: `Decided: [Theme switch](memo:${MEMO_ID})` },
    })
    expect(sendRes.ok()).toBeTruthy()

    await stampSummaryOntoBootstrap(page)
    await dropClientCache(page)
    await page.goto(`/w/${workspaceId}/s/${streamId}`)

    const card = memoCards(page).first()
    await expect(card).toBeVisible({ timeout: LOAD_TIMEOUT })

    const firstPaintHeight = await card.evaluate((el) => el.getBoundingClientRect().height)

    await expect(card).toContainText(/decision/i)
    await expect(card).toContainText("settings")
    await expect(card).toContainText("Switched the workspace theme to light")

    await page.waitForTimeout(2000)
    expect(await card.evaluate((el) => el.getBoundingClientRect().height)).toBe(firstPaintHeight)
  })
})
