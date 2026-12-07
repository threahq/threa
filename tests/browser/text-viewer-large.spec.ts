import { test, expect } from "@playwright/test"
import { createChannel, loginAndCreateWorkspace } from "./helpers"

/**
 * A large text file mounts only the rows near the screen. virtua lays nothing
 * out under jsdom, so what the windowing has to keep (the end of the file
 * reachable, a wide line reachable sideways from anywhere) needs a real
 * scroller.
 */

test.describe.configure({ timeout: 120_000 })

const LINE_COUNT = 30_000
const WIDE_LINE = 12_345
const WIDE_LINE_END = "end-of-wide-row"

function largeLog() {
  const lines = Array.from({ length: LINE_COUNT }, (_, index) =>
    index === WIDE_LINE
      ? `row ${index} ${"wide ".repeat(200)}${WIDE_LINE_END}`
      : `row ${index} synthetic log line long enough to carry the file past one mebibyte`
  )
  return { name: "server.log", mimeType: "text/plain", buffer: Buffer.from(lines.join("\n")) }
}

test("a large text file opens a screen at a time, with its end and its widest line in reach", async ({ page }) => {
  await loginAndCreateWorkspace(page, "text-viewer")
  await createChannel(page, `text-viewer-${Date.now().toString(36)}`)
  await page.reload()

  const composer = page.locator("[data-message-composer-root]").first()
  await expect(composer.locator(".tiptap")).toBeVisible({ timeout: 30_000 })
  await composer.locator('input[type="file"][multiple]').setInputFiles(largeLog())
  await composer.locator(".tiptap").click()
  await page.keyboard.type("the log")
  const send = composer.getByRole("button", { name: "Send", exact: true })
  await expect(send).toBeEnabled({ timeout: 30_000 })
  const posted = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/messages")
  )
  await send.click()
  await posted
  // A gallery opened on a message sent a moment ago is mounted afresh once as the message settles, which starts its
  // scroll over. The reload opens the file from a settled timeline.
  await page.reload()

  // The file tile, whose name starts with the filename: not the composer's "Remove server.log".
  await page.getByRole("button", { name: /^server\.log/ }).click({ timeout: 30_000 })
  const viewer = page.locator("[data-gallery-text-viewer]")
  await expect(viewer.getByText("row 0 synthetic", { exact: false })).toBeVisible({ timeout: 30_000 })
  const atTop = await viewer.evaluate((el) => ({
    mounted: el.querySelectorAll("*").length,
    scrollWidth: el.scrollWidth,
    wider: el.scrollWidth > el.clientWidth,
  }))

  await viewer.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect(viewer.getByText(`row ${LINE_COUNT - 1} synthetic`, { exact: false })).toBeVisible()

  // The widest line is far off screen from both ends, and the sideways range already has room for it.
  await viewer.evaluate(
    (el, at) => el.scrollTo(el.scrollWidth, el.scrollHeight * at - el.clientHeight / 2),
    WIDE_LINE / LINE_COUNT
  )
  // The row's own box is one panel wide and its text overflows it, so what has to be on screen is the text.
  await expect
    .poll(() =>
      viewer.evaluate((el, marker) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent?.indexOf(marker) ?? -1
          if (at === -1) continue
          const range = document.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + marker.length)
          const text = range.getBoundingClientRect()
          const panel = el.getBoundingClientRect()
          return (
            text.left >= panel.left && text.right <= panel.right && text.top >= panel.top && text.bottom <= panel.bottom
          )
        }
        return false
      }, WIDE_LINE_END)
    )
    .toBe(true)

  expect({
    mountsAScreenOfLines: atTop.mounted < 500,
    scrollsSideways: atTop.wider,
    sidewaysRangeHolds: await viewer.evaluate((el) => el.scrollWidth),
  }).toEqual({ mountsAScreenOfLines: true, scrollsSideways: true, sidewaysRangeHolds: atTop.scrollWidth })
})
