import { test, expect, type Locator, type Page } from "@playwright/test"
import {
  loginAndCreateWorkspaceViaApi,
  createChannelViaApi,
  expectApiOk,
  expectPaneFlash,
  panesSettled,
  waitForScrollIdle,
} from "./helpers"

test.describe.configure({ timeout: 150_000 })

const AGENT_REPLY_TIMEOUT = 45_000

async function seedMessages(
  page: Page,
  workspaceId: string,
  streamId: string,
  prefix: string,
  count: number
): Promise<void> {
  for (let n = 1; n <= count; n++) {
    await expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: `${prefix} msg-${String(n).padStart(3, "0")}` },
      }),
      `Send message ${n}`
    )
  }
}

function hostScroller(page: Page, streamId: string): Locator {
  return page.locator(`[data-stream-scroller="${streamId}"]`)
}

function hostRow(page: Page, streamId: string, prefix: string, num: number): Locator {
  return hostScroller(page, streamId)
    .locator("[data-message-id]")
    .filter({ hasText: `${prefix} msg-${String(num).padStart(3, "0")}` })
    .first()
}

async function scrollMetrics(
  page: Page,
  streamId: string
): Promise<{ scrollTop: number; topNum: number | null; fromBottom: number }> {
  return page.evaluate((id) => {
    const scroller = document.querySelector(`[data-stream-scroller="${id}"]`)
    if (!(scroller instanceof HTMLElement)) return { scrollTop: -1, topNum: null, fromBottom: -1 }
    const sr = scroller.getBoundingClientRect()
    let best: { num: number; top: number } | null = null
    for (const row of scroller.querySelectorAll<HTMLElement>(".message-item")) {
      const rr = row.getBoundingClientRect()
      if (rr.bottom <= sr.top + 1 || rr.top >= sr.bottom) continue
      const match = row.innerText.match(/msg-(\d+)/)
      if (!match) continue
      if (!best || rr.top < best.top) best = { num: Number(match[1]), top: rr.top }
    }
    return {
      scrollTop: Math.round(scroller.scrollTop),
      topNum: best?.num ?? null,
      fromBottom: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
    }
  }, streamId)
}

async function settledScrollMetrics(
  page: Page,
  streamId: string
): Promise<{ scrollTop: number; topNum: number | null; fromBottom: number }> {
  await waitForScrollIdle(page, `[data-stream-scroller="${streamId}"]`)
  return scrollMetrics(page, streamId)
}

async function openMessageActions(page: Page, streamId: string, prefix: string, num: number): Promise<void> {
  const row = hostRow(page, streamId, prefix, num)
  await row.hover()
  await row.getByRole("button", { name: /message actions/i }).click()
  await expect(page.getByRole("menuitem", { name: "Open an aside here" })).toBeVisible()
}

const asidePane = (page: Page) => page.getByTestId("aside-panel")
const asideChat = (page: Page) => page.getByTestId("aside-conversation")
const anchorRow = (page: Page, streamId: string) => hostScroller(page, streamId).locator("[data-aside-id]").first()

async function expectNoAsideChrome(page: Page): Promise<void> {
  await expect(asidePane(page)).toHaveCount(0)
}

const sidebarRow = (page: Page, streamId: string) =>
  page.getByRole("navigation", { name: "Sidebar navigation" }).locator(`a[href$="/s/${streamId}"]`)

async function expectNoToast(page: Page): Promise<void> {
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0)
}

test.describe("Aside — desktop surface", () => {
  let testId: string
  let workspaceId: string

  test.beforeEach(async ({ page }) => {
    const result = await loginAndCreateWorkspaceViaApi(page, "aside")
    testId = result.testId
    workspaceId = result.workspaceId
    await page.setViewportSize({ width: 1920, height: 600 })
  })

  test("opens from a message beside the host without scrolling it, and the companion answers in the aside", async ({
    page,
  }) => {
    const streamId = await createChannelViaApi(page, workspaceId, `aside-${testId}`, "public")
    const prefix = `[${testId}]`
    const messageCount = 40
    await seedMessages(page, workspaceId, streamId, prefix, messageCount)
    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(hostRow(page, streamId, prefix, messageCount)).toBeVisible({ timeout: 20000 })

    const scroller = hostScroller(page, streamId)
    const box = await scroller.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + 24)
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, -200)
          await waitForScrollIdle(page, `[data-stream-scroller="${streamId}"]`, 3)
          return (await scrollMetrics(page, streamId)).fromBottom
        },
        { timeout: 15000 }
      )
      .toBeGreaterThan(200)
    const topNum = (await settledScrollMetrics(page, streamId)).topNum
    expect(topNum).not.toBeNull()

    await openMessageActions(page, streamId, prefix, topNum! + 2)
    const anchorNum = (await settledScrollMetrics(page, streamId)).topNum
    await page.getByRole("menuitem", { name: "Open an aside here" }).click()

    await expect(asidePane(page)).toBeVisible({ timeout: 15000 })
    const asideId = await asidePane(page).getAttribute("data-aside-id")
    expect(asideId).toBeTruthy()

    await expect(hostScroller(page, streamId)).toHaveCount(1)
    await panesSettled(page)
    const asideBox = (await asidePane(page).boundingBox())!
    const hostBox = (await hostScroller(page, streamId).boundingBox())!
    expect(hostBox.x + hostBox.width).toBeLessThanOrEqual(asideBox.x + 1)

    await expect(anchorRow(page, streamId)).toHaveAttribute("data-aside-id", asideId!, { timeout: 15000 })
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-state", "open")
    expect((await settledScrollMetrics(page, streamId)).topNum).toBe(anchorNum)

    const asideEditor = asideChat(page).locator("[contenteditable='true']")
    await asideEditor.click()
    await page.keyboard.type("What is this about?")
    await page.keyboard.press("Meta+Enter")
    await expect(asideChat(page).locator(".message-item").filter({ hasText: "What is this about?" })).toBeVisible({
      timeout: 10000,
    })
    await expect(asideChat(page).getByText(/What you saw in/)).toBeVisible({ timeout: 15000 })
    await expect(
      asideChat(page)
        .locator(".message-item")
        .filter({ hasText: /stub response from the companion/ })
    ).toBeVisible({ timeout: AGENT_REPLY_TIMEOUT })
    const at = page.url()
    await expectPaneFlash(page, streamId, () =>
      asideChat(page)
        .getByRole("link", { name: /What you saw in/ })
        .click()
    )
    expect(page.url()).toBe(at)
    await expect(asidePane(page)).toBeVisible()
    await expect(hostScroller(page, streamId).getByText("What is this about?")).toHaveCount(0)
    await expect(hostScroller(page, streamId).locator(`a[href*="${asideId}"]`)).toHaveCount(0)
    await expectNoToast(page)

    await page.getByRole("button", { name: "Close aside" }).click()
    await expectNoAsideChrome(page)
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-attention", "quiet")
    await expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId: asideId, content: "And what comes next?" },
      }),
      "Ask in the closed aside"
    )
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-attention", "new", { timeout: AGENT_REPLY_TIMEOUT })
    await anchorRow(page, streamId).click()
    await expect(asidePane(page)).toBeVisible({ timeout: 10000 })
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-attention", "open")
    await expectNoToast(page)
  })

  test("should show an unread reply in the Inbox and open it beside its host from the sidebar", async ({ page }) => {
    const otherStreamId = await createChannelViaApi(page, workspaceId, `elsewhere-${testId}`, "public")
    const streamId = await createChannelViaApi(page, workspaceId, `aside-${testId}`, "public")
    await expectApiOk(
      await page.request.patch(`/api/workspaces/${workspaceId}/sidebar-config`, {
        data: {
          basePreset: "all",
          sections: [
            { id: "unread", spec: { kind: "unread" } },
            { id: "channels", spec: { kind: "type", streamType: "channel" } },
          ],
        },
      }),
      "Set a sidebar with an Inbox"
    )
    await seedMessages(page, workspaceId, streamId, `[${testId}]`, 1)
    const created = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
      data: { type: "aside", parentStreamId: streamId },
    })
    await expectApiOk(created, "Create an aside")
    const asideId = ((await created.json()) as { stream: { id: string } }).stream.id
    await page.goto(`/w/${workspaceId}/s/${otherStreamId}`)
    await expect(page.getByRole("heading", { name: `#elsewhere-${testId}`, level: 1 })).toBeVisible({ timeout: 20000 })
    await expect(sidebarRow(page, asideId)).toHaveCount(0)

    await expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId: asideId, content: "What should I answer?" },
      }),
      "Ask in the aside"
    )
    const inbox = page.locator("div.mb-4", { has: page.getByRole("heading", { name: "Inbox", level: 3 }) })
    await expect(inbox.locator(`a[href$="/s/${asideId}"]`)).toContainText(`#aside-${testId}`, {
      timeout: AGENT_REPLY_TIMEOUT,
    })

    const read = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/streams/${asideId}/read`)
    )
    await sidebarRow(page, asideId).first().click()
    await expect(asidePane(page)).toHaveAttribute("data-aside-id", asideId, { timeout: 15000 })
    await expect(hostScroller(page, streamId)).toHaveCount(1)
    expect(new URL(page.url()).pathname).toBe(`/w/${workspaceId}/s/${streamId}`)
    await expect(sidebarRow(page, asideId).first()).toHaveAttribute("aria-current", "page")
    await expect(asideChat(page).getByText(/stub response from the companion/)).toBeVisible({ timeout: 15000 })

    expect((await read).ok(), "the reply counts as read before the aside closes").toBe(true)
    await page.getByRole("button", { name: "Close aside" }).click()
    await expectNoAsideChrome(page)
    await expect(inbox.locator(`a[href$="/s/${asideId}"]`)).toHaveCount(0)
    await sidebarRow(page, asideId).first().click()
    await expect(asidePane(page)).toHaveAttribute("data-aside-id", asideId, { timeout: 15000 })
  })

  test("lives in the URL as a pane of its host: Back closes it, and a reload leaves it closed", async ({ page }) => {
    const streamId = await createChannelViaApi(page, workspaceId, `aside-${testId}`, "public")
    const prefix = `[${testId}]`
    const messageCount = 1
    await seedMessages(page, workspaceId, streamId, prefix, messageCount)
    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(hostRow(page, streamId, prefix, messageCount)).toBeVisible({ timeout: 20000 })
    const panelParam = () => new URL(page.url()).searchParams.get("panel")

    await openMessageActions(page, streamId, prefix, messageCount)
    await page.getByRole("menuitem", { name: "Open an aside here" }).click()
    await expect(asidePane(page)).toBeVisible({ timeout: 15000 })
    const asideId = await asidePane(page).getAttribute("data-aside-id")
    expect(panelParam()).toBe(`aside:${streamId}`)
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-state", "open", { timeout: 15000 })

    await page.goBack()
    await expectNoAsideChrome(page)
    expect(panelParam()).toBeNull()
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-state", "closed")

    await anchorRow(page, streamId).click()
    await expect(asidePane(page)).toHaveAttribute("data-aside-id", asideId!, { timeout: 10000 })
    expect(panelParam()).toBe(`aside:${streamId}`)

    await asidePane(page).getByTestId("aside-anchor-line").click()
    await expect.poll(() => new URL(page.url()).searchParams.get("m")).toBeTruthy()
    await expect(hostScroller(page, streamId).locator(".animate-highlight-flash")).toContainText(
      `${prefix} msg-${String(messageCount).padStart(3, "0")}`,
      { timeout: 10000 }
    )
    expect(panelParam()).toBe(`aside:${streamId}`)

    await page.reload()
    await expect(hostRow(page, streamId, prefix, messageCount)).toBeVisible({ timeout: 20000 })
    await expect.poll(panelParam).toBeNull()
    await expectNoAsideChrome(page)
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-state", "closed")
  })

  test("folds away on navigation, leaves the next stream clean, and resumes silently from the anchor row", async ({
    page,
  }) => {
    const otherStreamId = await createChannelViaApi(page, workspaceId, `elsewhere-${testId}`, "public")
    const streamId = await createChannelViaApi(page, workspaceId, `aside-${testId}`, "public")
    const prefix = `[${testId}]`
    const messageCount = 1
    await seedMessages(page, workspaceId, streamId, prefix, messageCount)
    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(hostRow(page, streamId, prefix, messageCount)).toBeVisible({ timeout: 20000 })

    const hostEditor = page.getByRole("main").locator("[data-editor-zone='main'] [contenteditable='true']").first()
    await hostEditor.click()
    await page.keyboard.type("/aside")
    const commandPopup = page.locator("[aria-label='Slash command suggestions']")
    await expect(commandPopup).toBeVisible({ timeout: 15_000 })
    await commandPopup
      .getByRole("option", { name: /^\/?aside\b/ })
      .first()
      .click()
    await page.keyboard.press("Meta+Enter")

    await expect(asidePane(page)).toBeVisible({ timeout: 15000 })
    const asideId = await asidePane(page).getAttribute("data-aside-id")
    expect(asideId).toBeTruthy()
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-aside-id", asideId!, { timeout: 15000 })

    await expect(hostScroller(page, streamId)).toHaveCount(1)
    await expect(asidePane(page).getByRole("group", { name: "Aside surface" })).toHaveCount(0)

    await page.getByRole("link", { name: `#elsewhere-${testId}` }).click()
    await expect(page.getByRole("heading", { name: `#elsewhere-${testId}`, level: 1 })).toBeVisible({ timeout: 10000 })
    await expectNoAsideChrome(page)
    expect(page.url()).toContain(otherStreamId)

    await sidebarRow(page, streamId).click()
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-aside-id", asideId!, { timeout: 15000 })
    await expectNoAsideChrome(page)
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-state", "closed")

    await anchorRow(page, streamId).click()
    await expect(asidePane(page)).toBeVisible({ timeout: 10000 })
    await expect(asidePane(page)).toHaveAttribute("data-aside-id", asideId!)
    await expect(anchorRow(page, streamId)).toHaveAttribute("data-state", "open")
    await expectNoToast(page)
  })
})
