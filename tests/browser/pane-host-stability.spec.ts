import { test, expect, type Locator, type Page } from "@playwright/test"
import {
  loginAndCreateWorkspaceViaApi,
  createChannelViaApi,
  expectApiOk,
  getPanelEditor,
  panesSettled,
} from "./helpers"

test.describe.configure({ timeout: 120_000 })

async function post(page: Page, workspaceId: string, streamId: string, content: string): Promise<string> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/messages`, { data: { streamId, content } })
  await expectApiOk(response, `post ${content}`)
  return ((await response.json()) as { message: { id: string } }).message.id
}

const scroller = (page: Page, streamId: string) => page.locator(`[data-stream-scroller="${streamId}"]`)

async function seedStreamWithThread(page: Page) {
  const { workspaceId } = await loginAndCreateWorkspaceViaApi(page, "pane-host")
  const streamId = await createChannelViaApi(page, workspaceId, `panes-${Date.now().toString(36)}`, "public")
  const ids: string[] = []
  for (let i = 0; i < 40; i++) {
    ids.push(
      await post(page, workspaceId, streamId, `filler ${String(i).padStart(2, "0")} gives the timeline a scroll`)
    )
  }
  const parentId = ids[20]
  const response = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
    data: { type: "thread", parentStreamId: streamId, parentAnchorId: parentId },
  })
  await expectApiOk(response, "create thread")
  const threadId = ((await response.json()) as { stream: { id: string } }).stream.id
  await post(page, workspaceId, threadId, "a reply in the thread")
  await page.goto(`/w/${workspaceId}/s/${streamId}`)
  await expect(scroller(page, streamId)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId("settle-mask")).toHaveCount(0, { timeout: 30_000 })
  return { streamId, threadId, parentId }
}
const parentRow = (page: Page, parentId: string) =>
  page.locator(`[data-editor-zone="main"] [data-message-id="${parentId}"]`).first()
const threadReply = (page: Page, threadId: string) =>
  page.locator(`[data-panel-tab="${threadId}"]`).getByText("a reply in the thread")
const panelHandle = (page: Page) => page.getByRole("separator", { name: "Resize thread panel" })

async function tag(target: Locator, name: string) {
  await target.first().evaluate((el, n) => {
    ;(el as unknown as Record<string, string>).__paneTag = n
  }, name)
}

async function tagOf(target: Locator): Promise<string | null> {
  return target.first().evaluate((el) => (el as unknown as Record<string, string>).__paneTag ?? null)
}

async function revealParent(page: Page, streamId: string, parentId: string) {
  await expect
    .poll(async () => {
      if ((await parentRow(page, parentId).count()) > 0) return true
      await scroller(page, streamId).evaluate((el) => el.scrollBy(0, -400))
      return false
    })
    .toBe(true)
  await parentRow(page, parentId).evaluate((el) => el.scrollIntoView({ block: "center" }))
}

async function openThread(page: Page, parentId: string, threadId: string) {
  await parentRow(page, parentId)
    .getByRole("link", { name: /1 reply/i })
    .press("Enter")
  await expect(threadReply(page, threadId)).toBeVisible()
}

test("should keep the timeline and thread panel mounted through open, close and the phone breakpoint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  const { streamId, threadId, parentId } = await seedStreamWithThread(page)
  await tag(scroller(page, streamId), "main")
  await revealParent(page, streamId, parentId)

  await openThread(page, parentId, threadId)
  await expect.poll(async () => Math.round((await page.getByTestId("panel").boundingBox())?.width ?? 0)).toBe(480)
  await panesSettled(page)
  const main = (await page.locator('[data-editor-zone="main"]').boundingBox())!
  const panel = (await page.getByTestId("panel").boundingBox())!
  expect(Math.round(main.x + main.width)).toBe(Math.round(panel.x))
  await tag(threadReply(page, threadId), "thread")
  await getPanelEditor(page).click()
  await page.keyboard.type("half a thought")

  await page.setViewportSize({ width: 400, height: 800 })
  await expect.poll(async () => Math.round((await page.getByTestId("panel").boundingBox())?.width ?? 0)).toBe(400)
  await expect(scroller(page, streamId)).not.toBeVisible()
  expect(await tagOf(threadReply(page, threadId))).toBe("thread")
  expect(await tagOf(scroller(page, streamId))).toBe("main")
  await expect(getPanelEditor(page)).toContainText("half a thought")

  await page.setViewportSize({ width: 1400, height: 900 })
  await expect.poll(async () => Math.round((await page.getByTestId("panel").boundingBox())?.width ?? 0)).toBe(480)
  expect(await tagOf(threadReply(page, threadId))).toBe("thread")
  expect(await tagOf(scroller(page, streamId))).toBe("main")
  await expect(getPanelEditor(page)).toContainText("half a thought")

  await page.goBack()
  await expect(threadReply(page, threadId)).toHaveCount(0)
  await expect
    .poll(async () => {
      const box = await page.getByTestId("main-pane").boundingBox()
      return Math.round((box?.x ?? 0) + (box?.width ?? 0))
    })
    .toBe(1400)
  await expect(panelHandle(page)).toHaveCount(0)
  expect(await tagOf(scroller(page, streamId))).toBe("main")
  await expect(scroller(page, streamId)).toBeVisible()
})
