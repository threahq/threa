import { test, expect, request, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, expectApiOk, sendApiOk } from "./helpers"

test.describe.configure({ timeout: 600_000 })

const TOTAL = 185
const MATCH_POSITIONS = [45, 175]

async function seedMessages(page: Page, workspaceId: string, streamId: string): Promise<void> {
  const otherAuthor = await request.newContext({ baseURL: new URL(page.url()).origin })
  try {
    await expectApiOk(
      await otherAuthor.post("/api/dev/login", {
        data: { email: `search-seed-${streamId}@example.com`, name: "Search seed author" },
      }),
      "Log in second seed author"
    )
    await expectApiOk(
      await otherAuthor.post(`/api/dev/workspaces/${workspaceId}/join`, { data: { role: "member" } }),
      "Second seed author joins workspace"
    )
    await expectApiOk(
      await otherAuthor.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`),
      "Second seed author joins channel"
    )

    const BATCH_SIZE = 10
    const send = async (i: number) => {
      const matchIndex = MATCH_POSITIONS.indexOf(i)
      const content =
        matchIndex >= 0
          ? `Note ${i}: the pelican lands here (match ${matchIndex + 1} of ${MATCH_POSITIONS.length}).`
          : `Filler ${i}: routine update about nothing in particular.`
      const author = i % 2 === 0 ? page.request : otherAuthor
      await sendApiOk(
        () => author.post(`/api/workspaces/${workspaceId}/messages`, { data: { streamId, content } }),
        `Send message ${i}`
      )
    }
    for (let start = 1; start <= TOTAL; start += BATCH_SIZE) {
      const batch: Promise<void>[] = []
      for (let i = start; i <= Math.min(start + BATCH_SIZE - 1, TOTAL); i++) batch.push(send(i))
      await Promise.all(batch)
    }
  } finally {
    await otherAuthor.dispose()
  }
}

async function activeMatchInView(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const row = document.querySelector("[data-message-id]")
    let el = row?.parentElement ?? null
    while (el && el.scrollHeight <= el.clientHeight + 4) el = el.parentElement
    const match = Array.from(document.querySelectorAll<HTMLElement>("[data-message-id]")).find((n) =>
      n.textContent?.includes("the pelican lands here (match 1 ")
    )
    if (!el || !match) return false
    const sr = el.getBoundingClientRect()
    const mr = match.getBoundingClientRect()
    return mr.bottom > sr.top && mr.top < sr.bottom
  })
}

test("cycles through matches in both directions, and a scroll away is never overridden", async ({ page }) => {
  await loginAndCreateWorkspace(page, "search-cycle")
  await createChannel(page, `search-cycle-${Date.now().toString(36)}`)

  const url = page.url()
  const workspaceId = url.match(/\/w\/([^/]+)/)?.[1]
  const streamId = url.match(/\/s\/([^/?]+)/)?.[1]
  expect(workspaceId && streamId, `ids in URL: ${url}`).toBeTruthy()

  await page.goto(`/w/${workspaceId}`)
  await seedMessages(page, workspaceId!, streamId!)
  await page.goto(url)
  await expect(page.locator("[data-message-id]").getByText(`Filler ${TOTAL - 1}:`)).toBeVisible({ timeout: 30_000 })

  await page.keyboard.press("ControlOrMeta+f")
  const input = page.getByPlaceholder("Search in conversation...")
  await input.waitFor()
  await input.pressSequentially("pelican", { delay: 30 })
  await expect(page.getByText("2/2", { exact: true })).toBeVisible({ timeout: 15_000 })

  const matchVisible = (matchNumber: number) =>
    expect(
      page.locator("[data-message-id]").getByText(`(match ${matchNumber} of ${MATCH_POSITIONS.length})`).first()
    ).toBeVisible({ timeout: 15_000 })

  await input.press("Enter")
  await matchVisible(1)
  await input.press("Enter")
  await matchVisible(2)
  await input.press("Shift+Enter")
  await matchVisible(1)

  await page.mouse.move(640, 400)
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, -400)
  }
  await expect
    .poll(() => activeMatchInView(page), {
      timeout: 10000,
      message: "scrolling away should leave the active match out of view",
    })
    .toBe(false)
  await page.waitForTimeout(4000)
  expect(await activeMatchInView(page)).toBe(false)
})
