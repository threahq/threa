import { test, expect } from "@playwright/test"
import {
  loginAndCreateWorkspace,
  loginInNewContext,
  createChannel,
  expectApiOk,
  generateTestId,
  editLastMessageViaArrowUp,
  devJoinStream,
} from "./helpers"

test.describe("Edit last message (ArrowUp)", () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test("opens the last message in edit mode when editor is empty", async ({ page }) => {
    await loginAndCreateWorkspace(page, "elm-basic")

    const channelName = `elm-basic-${Date.now()}`
    await createChannel(page, channelName, { switchToAll: false })
    await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15_000 })

    const content = `Last message to edit ${Date.now()}`
    await page.locator("[contenteditable='true']").click()
    await page.keyboard.type(content)
    await page.keyboard.press("Enter")

    await expect(page.getByRole("main").locator(".message-item").getByText(content).first()).toBeVisible({
      timeout: 15_000,
    })

    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled({ timeout: 15_000 })

    await editLastMessageViaArrowUp(page)
  })

  test("scrolls off-screen message into view and opens edit", async ({ browser }) => {
    test.setTimeout(120000)
    const testId = generateTestId()
    const channelName = `elm-scroll-${testId}`

    const userA = await loginInNewContext(browser, `elm-a-${testId}@example.com`, `ELM A ${testId}`)
    await userA.page.setViewportSize({ width: 1280, height: 500 })

    const createWsRes = await userA.page.request.post("/api/workspaces", {
      data: { name: `ELM Scroll ${testId}` },
    })
    await expectApiOk(createWsRes, "Create workspace")
    const { workspace } = (await createWsRes.json()) as { workspace: { id: string } }
    const workspaceId = workspace.id

    await userA.page.goto(`/w/${workspaceId}`)
    await expect(userA.page.getByRole("button", { name: "+ New Channel" })).toBeVisible({ timeout: 10000 })
    await createChannel(userA.page, channelName, { switchToAll: false })

    const streamMatch = userA.page.url().match(/\/s\/([^/?]+)/)
    expect(streamMatch).toBeTruthy()
    const streamId = streamMatch![1]

    const firstMessage = `First A message ${testId}`
    await userA.page.locator("[contenteditable='true']").click()
    await userA.page.keyboard.type(firstMessage)
    await userA.page.getByRole("button", { name: "Send" }).click()
    await expect(userA.page.getByRole("main").locator(".message-item").getByText(firstMessage)).toBeVisible({
      timeout: 15_000,
    })

    const userB = await loginInNewContext(browser, `elm-b-${testId}@example.com`, `ELM B ${testId}`)

    await userB.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, { data: { role: "member" } })
    await devJoinStream(userB.page, workspaceId, streamId)

    const fillerText = `Filler B ${testId}`
    for (let i = 1; i <= 20; i++) {
      await userB.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: {
          streamId,
          contentJson: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: `${fillerText} #${i}` }] }],
          },
          contentMarkdown: `${fillerText} #${i}`,
        },
      })
    }

    await userA.page.goto("about:blank")
    await userA.page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(userA.page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15000 })

    const lastFillerEl = userA.page.getByRole("main").locator(".message-item").getByText(`${fillerText} #20`).first()
    await expect(lastFillerEl).toBeVisible({ timeout: 15000 })

    const firstMessageEl = userA.page.getByRole("main").locator(".message-item").getByText(firstMessage).first()
    await expect(async () => {
      await lastFillerEl.scrollIntoViewIfNeeded()
      await expect(firstMessageEl).not.toBeInViewport()
    }).toPass({ timeout: 10000 })

    await editLastMessageViaArrowUp(userA.page, { scrollTarget: firstMessageEl })

    await userA.context.close()
    await userB.context.close()
  })
})
