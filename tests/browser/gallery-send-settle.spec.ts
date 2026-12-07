import { test, expect } from "@playwright/test"
import { createChannel, generateTestId, loginAndCreateWorkspace } from "./helpers"

/**
 * A file opened from a message that is still sending stays open, in place,
 * when the send lands: the row swaps its pending rendering for the sent one
 * underneath an open gallery.
 */

test.describe.configure({ timeout: 90_000 })

const LINE_COUNT = 3_000

function notes() {
  const lines = Array.from({ length: LINE_COUNT }, (_, index) => `line ${index} of a synthetic note`)
  return { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(lines.join("\n")) }
}

test("a file opened while its message sends keeps its place when the send lands", async ({ page }) => {
  await loginAndCreateWorkspace(page, "gallery-settle")
  await createChannel(page, `gallery-settle-${generateTestId()}`)

  const composer = page.locator("[data-message-composer-root]").first()
  await expect(composer.locator(".tiptap")).toBeVisible({ timeout: 30_000 })
  await composer.locator('input[type="file"][multiple]').setInputFiles(notes())
  await composer.locator(".tiptap").click()
  await page.keyboard.type("the notes")
  const send = composer.getByRole("button", { name: "Send", exact: true })
  await expect(send).toBeEnabled({ timeout: 30_000 })

  let releaseSend = () => {}
  const held = new Promise<void>((resolve) => (releaseSend = resolve))
  await page.route(
    (url) => url.pathname.endsWith("/messages"),
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback()
      await held
      await route.fallback()
    }
  )
  const posted = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/messages")
  )
  await send.click()

  const row = page.getByRole("main").locator(".message-item").filter({ hasText: "the notes" })
  await row.getByRole("button", { name: /^notes\.txt/ }).click({ timeout: 30_000 })
  const viewer = page.locator("[data-gallery-text-viewer]")
  await expect(viewer.getByText("line 0 of", { exact: false })).toBeVisible({ timeout: 30_000 })
  await viewer.evaluate((el) => {
    el.scrollTo(0, el.scrollHeight / 2)
    ;(el.closest("[role=dialog]") as HTMLElement & { openedWhileSending?: true }).openedWhileSending = true
  })
  const scrolledTo = await viewer.evaluate((el) => el.scrollTop)
  await expect(row.getByText("Sending...")).toBeVisible({ timeout: 10_000 })

  releaseSend()
  expect((await posted).status()).toBe(201)
  await expect(row.getByText("Sending...")).toBeHidden({ timeout: 10_000 })

  expect(
    await viewer.evaluate((el) => ({
      sameDialog: (el.closest("[role=dialog]") as HTMLElement & { openedWhileSending?: true }).openedWhileSending,
      scrollTop: el.scrollTop,
    }))
  ).toEqual({ sameDialog: true, scrollTop: scrolledTo })
})
