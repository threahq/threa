import { test, expect, type BrowserContext, type Page } from "@playwright/test"
import { devJoinStream, loginInNewContext, switchToAllView, waitForWorkspaceProvisioned } from "./helpers"

function activityLink(page: Page, workspaceId: string) {
  return page.locator(`a[href="/w/${workspaceId}/activity"]`)
}

const ACTIVITY_BADGE_COUNT = /^[1-9]\d*$/

async function waitForStreamReadState(page: Page, workspaceId: string, streamId: string) {
  await expect
    .poll(
      async () => {
        const bootstrapRes = await page.request.get(`/api/workspaces/${workspaceId}/bootstrap`)
        if (!bootstrapRes.ok()) return -1

        const body = (await bootstrapRes.json()) as {
          data: {
            unreadCounts: Record<string, number>
            mentionCounts: Record<string, number>
            activityCounts: Record<string, number>
          }
        }

        return (
          (body.data.unreadCounts[streamId] ?? 0) +
          (body.data.mentionCounts[streamId] ?? 0) +
          (body.data.activityCounts[streamId] ?? 0)
        )
      },
      { timeout: 20000 }
    )
    .toBe(0)
}

test.describe("Activity Feed", () => {
  test("should show mention badge and activity feed when @mentioned by another user", async ({ browser }) => {
    test.setTimeout(60000)

    const testId = Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    const userAEmail = `mentioner-${testId}@example.com`
    const userAName = `Mentioner ${testId}`
    const userBEmail = `mentionee-${testId}@example.com`
    const userBName = `Mentionee ${testId}`

    const ctxA = await loginInNewContext(browser, userAEmail, userAName)
    let ctxB: { context: BrowserContext; page: Page } | undefined

    try {
      const createWsRes = await ctxA.page.request.post("/api/workspaces", {
        data: { name: `Mention Test ${testId}`, slug: `mention-${testId}` },
      })
      expect(createWsRes.ok()).toBeTruthy()
      const { workspace } = (await createWsRes.json()) as { workspace: { id: string } }
      const workspaceId = workspace.id
      await waitForWorkspaceProvisioned(ctxA.page, workspaceId)

      const channelSlug = `mentions-${testId}`
      const createStreamRes = await ctxA.page.request.post(`/api/workspaces/${workspaceId}/streams`, {
        data: { type: "channel", slug: channelSlug, visibility: "public" },
      })
      expect(createStreamRes.ok()).toBeTruthy()
      const { stream } = (await createStreamRes.json()) as { stream: { id: string } }
      const streamId = stream.id

      ctxB = await loginInNewContext(browser, userBEmail, userBName)

      const joinWsRes = await ctxB.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
        data: { role: "member" },
      })
      expect(joinWsRes.ok()).toBeTruthy()
      const { user: userB } = (await joinWsRes.json()) as { user: { id: string; slug: string } }
      const userBSlug = userB.slug

      await devJoinStream(ctxB.page, workspaceId, streamId)

      await ctxB.page.goto(`/w/${workspaceId}`)
      const actLink = activityLink(ctxB.page, workspaceId)
      await expect(actLink).toBeVisible({ timeout: 10000 })

      await switchToAllView(ctxB.page)
      const channelLink = ctxB.page.getByRole("link", { name: `#${channelSlug}` })
      await expect(channelLink).toBeVisible({ timeout: 10000 })

      const mentionText = `Hey @${userBSlug} please review this ${testId}`
      const sendMsgRes = await ctxA.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: mentionText },
      })
      expect(sendMsgRes.ok()).toBeTruthy()

      await expect(channelLink.locator("span.text-destructive")).toBeVisible({ timeout: 15000 })

      await expect(actLink.getByText(ACTIVITY_BADGE_COUNT)).toBeVisible({ timeout: 10000 })

      await actLink.click()
      await expect(ctxB.page).toHaveURL(new RegExp(`/w/${workspaceId}/activity`))

      const mainContent = ctxB.page.getByRole("main")
      const mentionActivity = mainContent.getByRole("link").filter({ hasText: "mentioned you in" })
      await expect(mentionActivity).toBeVisible({ timeout: 10000 })
      await expect(mentionActivity.getByText(`#${channelSlug}`)).toBeVisible()

      await expect(mentionActivity.getByText(/please review this/)).toBeVisible()

      await mentionActivity.click()
      await expect(ctxB.page).toHaveURL(new RegExp(`/w/${workspaceId}/s/${streamId}`))

      await expect(ctxB.page.getByText(`please review this ${testId}`).first()).toBeVisible({ timeout: 10000 })

      await waitForStreamReadState(ctxB.page, workspaceId, streamId)
      await actLink.click()
      await expect(ctxB.page).toHaveURL(new RegExp(`/w/${workspaceId}/activity`))

      await expect(channelLink.locator("span.text-destructive")).not.toBeVisible({ timeout: 10000 })
      await expect(actLink.getByText(ACTIVITY_BADGE_COUNT)).not.toBeVisible({ timeout: 10000 })
    } finally {
      await ctxA.context.close()
      if (ctxB) await ctxB.context.close()
    }
  })
})
