import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, createScratchpadFromSidebar, generateTestId } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const MESSAGE = "First message in an empty window"

test("a catch-up page never hides a message sent into a window that opened empty", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 2200 })
  await loginAndCreateWorkspace(page)

  await page.route(/\/streams\/stream_[^/]+\/bootstrap(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url())
    const after = url.searchParams.get("after")
    if (after !== null) url.searchParams.set("after", String(Math.max(1, Number(after) - 1)))
    const response = await route.fetch({ url: url.toString() })
    const body = (await response.json()) as { data: { events: unknown[] } }
    const data = after === null ? { ...body.data, events: [] } : body.data
    await route.fulfill({ response, json: { ...body, data } })
  })

  const channel = `floor-${generateTestId()}`
  await createChannel(page, channel, { switchToAll: false })
  await createScratchpadFromSidebar(page)
  await expect(page).toHaveURL(/\/s\/draft_/, { timeout: 10000 })

  const editor = page.locator("[contenteditable='true']").first()
  await editor.click()
  await editor.pressSequentially(MESSAGE)
  await expect(editor).toContainText(MESSAGE, { timeout: 10000 })
  await page.getByRole("button", { name: "Send", exact: true }).first().click()
  await expect(page).toHaveURL(/\/s\/stream_/, { timeout: 20000 })

  const timeline = page.getByTestId("stream-timeline")
  await expect(timeline).toContainText(MESSAGE)
  await expect(timeline).toContainText("stub response from the companion", { timeout: 30000 })

  const scratchpadUrl = page.url()
  const streamId = /\/s\/(stream_[^/?#]+)/.exec(scratchpadUrl)?.[1]
  await page
    .getByRole("link", { name: new RegExp(channel) })
    .first()
    .click()
  await expect(page).not.toHaveURL(scratchpadUrl)
  await expect(timeline).not.toContainText(MESSAGE)
  const catchUp = page.waitForResponse((response) => response.url().includes(`/streams/${streamId}/bootstrap?after=`))
  await page.goBack()
  const returned = (await (await catchUp).json()) as { data: { events: unknown[] } }
  expect(returned.data.events.length).toBeGreaterThan(0)
  await expect(timeline).toContainText("stub response from the companion")

  const samples = await page.evaluate(
    (message) =>
      new Promise<boolean[]>((resolve) => {
        const timeline = document.querySelector('[data-testid="stream-timeline"]')
        const samples: boolean[] = []
        const start = performance.now()
        const tick = () => {
          samples.push((timeline?.textContent ?? "").includes(message))
          if (performance.now() - start >= 2000) resolve(samples)
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    MESSAGE
  )
  expect(samples.length).toBeGreaterThan(0)
  expect(samples).toEqual(samples.map(() => true))
})
