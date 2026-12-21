import { test, expect, type Page } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel, expectApiOk, openPhoneSidebar } from "./helpers"

test.describe.configure({ timeout: 120_000 })

function extractIds(page: Page): { workspaceId: string; streamId: string } {
  const url = page.url()
  const workspaceMatch = url.match(/\/w\/([^/]+)/)
  const streamMatch = url.match(/\/s\/([^/?]+)/)
  if (!workspaceMatch || !streamMatch) throw new Error(`Could not extract IDs from URL: ${url}`)
  return { workspaceId: workspaceMatch[1], streamId: streamMatch[1] }
}

async function setUpChannel(page: Page) {
  const { testId } = await loginAndCreateWorkspace(page, "stream-board-view")
  await createChannel(page, `board-view-${testId}`)
  const { workspaceId, streamId } = extractIds(page)
  const res = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
    data: { streamId, content: `[${testId}] opening message`, conversation: { intent: "new" } },
  })
  await expectApiOk(res, "Send opening message")
  return { workspaceId, streamId, testId }
}

const viewSwitch = (page: Page) => page.getByRole("group", { name: "Stream view" })

async function expectView(page: Page, streamId: string, view: "Timeline" | "Board") {
  await expect(viewSwitch(page).getByRole("link", { name: view })).toHaveAttribute("aria-current", "true")
  const boardParam = new URL(page.url()).searchParams.get("board") ?? ""
  expect(boardParam.split(",").includes(streamId)).toBe(view === "Board")
}

const historyLength = (page: Page) => page.evaluate(() => window.history.length)

test.describe("Stream Board view", () => {
  test("should switch a plain stream URL to Board and back to Timeline, replacing history", async ({ page }) => {
    const { workspaceId, streamId, testId } = await setUpChannel(page)
    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(page.getByRole("main").getByText(`[${testId}] opening message`)).toBeVisible({ timeout: 30_000 })
    const before = await historyLength(page)

    await viewSwitch(page).getByRole("link", { name: "Board" }).click()
    await expectView(page, streamId, "Board")

    await viewSwitch(page).getByRole("link", { name: "Timeline" }).click()
    await expectView(page, streamId, "Timeline")
    await expect(page.getByRole("main").getByText(`[${testId}] opening message`)).toBeVisible()
    expect(await historyLength(page)).toBe(before)
  })

  test("should leave Board view through View in Timeline after sending", async ({ page }) => {
    const { workspaceId, streamId, testId } = await setUpChannel(page)
    await page.goto(`/w/${workspaceId}/s/${streamId}?board=${streamId}`)
    await expectView(page, streamId, "Board")

    const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
    await expect(composer).toBeVisible({ timeout: 15_000 })
    await composer.click()
    await composer.pressSequentially(`[${testId}] sent from board`, { delay: 3 })
    const sent = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && /\/messages$/.test(response.url()) && response.status() === 201
    )
    await page.keyboard.press("Enter")
    await sent

    await page.getByRole("link", { name: "View in Timeline" }).click()
    await expectView(page, streamId, "Timeline")
    await expect(page.getByRole("main").getByText(`[${testId}] sent from board`)).toBeVisible({ timeout: 15_000 })
  })

  test("should switch views through the stream sheet on a phone", async ({ page }) => {
    const { workspaceId, streamId } = await setUpChannel(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/w/${workspaceId}/s/${streamId}`)

    const openSheet = async () => {
      await page
        .getByTestId("main-pane")
        .getByRole("button", { name: /stream details and actions/ })
        .click()
      await expect(viewSwitch(page)).toBeVisible()
    }

    await openSheet()
    await viewSwitch(page).getByRole("link", { name: "Board" }).click()
    await expect(viewSwitch(page)).toBeHidden()
    await expect.poll(() => new URL(page.url()).searchParams.get("board")).toBe(streamId)

    await openSheet()
    await expect(viewSwitch(page).getByRole("link", { name: "Board" })).toHaveAttribute("aria-current", "true")
    await viewSwitch(page).getByRole("link", { name: "Timeline" }).click()
    await expect(viewSwitch(page)).toBeHidden()
    await expect.poll(() => new URL(page.url()).searchParams.get("board")).toBeNull()

    await openSheet()
    await expect(viewSwitch(page).getByRole("link", { name: "Timeline" })).toHaveAttribute("aria-current", "true")
  })
})

test.describe("Stream Board view on a touch phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test("should stay in Board view when the open stream is tapped in the sidebar", async ({ page }) => {
    const { workspaceId, streamId, testId } = await setUpChannel(page)
    await page.goto(`/w/${workspaceId}/s/${streamId}?board=${streamId}`)
    await expect(page.getByTestId("main-pane").getByText(`[${testId}] opening message`)).toBeVisible({
      timeout: 30_000,
    })

    await openPhoneSidebar(page)
    const sidebar = page.getByRole("navigation", { name: "Sidebar navigation" })
    await sidebar
      .getByRole("link", { name: new RegExp(`board-view-${testId}`) })
      .first()
      .tap({ force: true })

    await expect(sidebar.getByRole("button", { name: "Collapse sidebar" })).toBeHidden()
    expect(new URL(page.url()).searchParams.get("board")).toBe(streamId)
    await page
      .getByTestId("main-pane")
      .getByRole("button", { name: /stream details and actions/ })
      .tap()
    await expect(viewSwitch(page).getByRole("link", { name: "Board" })).toHaveAttribute("aria-current", "true")
  })
})

test.describe("Board Filter menu on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test("should give every row, button and find box in the Filter menu a 40px touch target", async ({ page }) => {
    const { workspaceId } = await setUpChannel(page)
    await page.goto(`/w/${workspaceId}/board`)

    await page.getByRole("button", { name: /^Filter/ }).tap()
    const menu = page.getByRole("dialog")
    await menu.getByRole("region", { name: "Streams" }).getByRole("button", { pressed: false }).first().tap()
    await expect(menu.getByRole("button", { name: "Clear streams" })).toBeVisible()

    const small = await menu.locator("button, input").evaluateAll((buttons) =>
      buttons
        .map((button) => {
          const box = button.getBoundingClientRect()
          const touch = getComputedStyle(button, "::before")
          const touchHeight = touch.content === "none" ? 0 : parseFloat(touch.height) || 0
          const touchWidth = touch.content === "none" ? 0 : parseFloat(touch.width) || 0
          return {
            name: button.getAttribute("aria-label") ?? button.textContent ?? "",
            width: Math.max(box.width, touchWidth),
            height: Math.max(box.height, touchHeight),
          }
        })
        .filter(({ width, height }) => width > 0 && (height < 40 || width < 40))
        .map(({ name, width, height }) => `${name.trim()} ${Math.round(width)}x${Math.round(height)}`)
    )
    expect(small).toEqual([])
  })
})
