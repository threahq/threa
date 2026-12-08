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

/**
 * E2E tests for the "press ArrowUp in empty composer to edit last message" feature.
 *
 * The Cancel button is the sentinel: it is only rendered inside the inline edit form,
 * so its presence/absence reliably signals whether edit mode is open.
 */

test.describe("Edit last message (ArrowUp)", () => {
  // All tests use a desktop viewport — the feature is desktop-only.
  test.use({ viewport: { width: 1280, height: 800 } })

  test("opens the last message in edit mode when editor is empty", async ({ page }) => {
    await loginAndCreateWorkspace(page, "elm-basic")

    const channelName = `elm-basic-${Date.now()}`
    await createChannel(page, channelName, { switchToAll: false })
    await expect(page.locator("[contenteditable='true']")).toBeVisible({ timeout: 5000 })

    const content = `Last message to edit ${Date.now()}`
    await page.locator("[contenteditable='true']").click()
    await page.keyboard.type(content)
    await page.keyboard.press("Enter")

    await expect(page.getByRole("main").locator(".message-item").getByText(content).first()).toBeVisible({
      timeout: 5000,
    })

    // Editor should be empty after sending before ArrowUp can trigger inline edit.
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled({ timeout: 5000 })

    // Inline edit form opens (ArrowUp re-issued until it does — see helper).
    await editLastMessageViaArrowUp(page)
  })

  test("scrolls off-screen message into view and opens edit", async ({ browser }) => {
    // Headroom for editLastMessageViaArrowUp's worst-case recovery: a stalled
    // scroll-to-edit can take a few full settle windows before it lands.
    test.setTimeout(120000)
    const testId = generateTestId()
    const channelName = `elm-scroll-${testId}`

    // ── User A: create workspace + channel, send first message ──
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
      timeout: 5000,
    })

    // ── User B: join and send many messages via API to push A's message off screen ──
    const userB = await loginInNewContext(browser, `elm-b-${testId}@example.com`, `ELM B ${testId}`)

    await userB.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, { data: { role: "member" } })
    await devJoinStream(userB.page, workspaceId, streamId)

    // Send 20 messages via API (much faster than UI interactions)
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

    // ── User A: hard-reload to get a fresh bootstrap with filler messages ──
    // Navigate to about:blank first to fully teardown React state (TanStack cache,
    // hook state), then navigate to the stream URL. This gets a clean bootstrap from
    // the database which now has all 20 fillers plus User A's original message.
    await userA.page.goto("about:blank")
    await userA.page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(userA.page.locator("[contenteditable='true']")).toBeVisible({ timeout: 15000 })

    const lastFillerEl = userA.page.getByRole("main").locator(".message-item").getByText(`${fillerText} #20`).first()
    await expect(lastFillerEl).toBeVisible({ timeout: 15000 })

    // Cold load opens at the live bottom (the tail), so with the 20 fillers after
    // it User A's first message is already off-screen above. Re-assert that via a
    // scroll-to-tail — the precondition for the ArrowUp scroll-into-view below —
    // and retry the scroll-then-check so a settle still converging its final
    // scroll position can't leave a single scroll undone.
    const firstMessageEl = userA.page.getByRole("main").locator(".message-item").getByText(firstMessage).first()
    await expect(async () => {
      await lastFillerEl.scrollIntoViewIfNeeded()
      await expect(firstMessageEl).not.toBeInViewport()
    }).toPass({ timeout: 10000 })

    // Press ArrowUp in the empty composer: the inline edit form opens AND the
    // off-screen target scrolls into view. Both are re-issued under load — the
    // in-app trigger's scroll-into-view can lose to a tail re-pin (see helper).
    await editLastMessageViaArrowUp(userA.page, { scrollTarget: firstMessageEl })

    await userA.context.close()
    await userB.context.close()
  })
})
