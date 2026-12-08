import { test, expect, type BrowserContext, type Page } from "@playwright/test"
import { devJoinStream, loginInNewContext, switchToAllView, waitForWorkspaceProvisioned } from "./helpers"

/**
 * Activity feed E2E tests.
 *
 * Tests the full @mention → activity feed flow across two users:
 * 1. User A creates workspace + channel
 * 2. User B joins workspace + channel, opens the workspace in browser
 * 3. User A sends a message mentioning User B by @slug
 * 4. User B sees: mention indicator (@) on stream, activity count on sidebar Activity link
 * 5. User B navigates to Activity page, sees the mention
 * 6. User B clicks activity → navigates to stream, mention indicator clears after reading
 */

/** Stable locator for the Activity sidebar link (accessible name changes when badge appears) */
function activityLink(page: Page, workspaceId: string) {
  return page.locator(`a[href="/w/${workspaceId}/activity"]`)
}

// The Activity badge shows the aggregate unread-activity count, which includes
// incidental rows like the `member_added` activity created when the user joins
// the channel — not just the mention. Match any positive count rather than a
// brittle exact number; mention-specific assertions live on the activity feed.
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

    // ──── User A: Create workspace + channel via API ────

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

      // ──── User B: Join workspace + channel via API, then open in browser ────

      ctxB = await loginInNewContext(browser, userBEmail, userBName)

      const joinWsRes = await ctxB.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
        data: { role: "member" },
      })
      expect(joinWsRes.ok()).toBeTruthy()
      const { user: userB } = (await joinWsRes.json()) as { user: { id: string; slug: string } }
      const userBSlug = userB.slug

      await devJoinStream(ctxB.page, workspaceId, streamId)

      // Navigate User B to the workspace
      await ctxB.page.goto(`/w/${workspaceId}`)
      const actLink = activityLink(ctxB.page, workspaceId)
      await expect(actLink).toBeVisible({ timeout: 10000 })

      // Switch to All view so channel is visible in sidebar
      await switchToAllView(ctxB.page)
      const channelLink = ctxB.page.getByRole("link", { name: `#${channelSlug}` })
      await expect(channelLink).toBeVisible({ timeout: 10000 })

      // ──── User A: Send message mentioning User B ────

      const mentionText = `Hey @${userBSlug} please review this ${testId}`
      const sendMsgRes = await ctxA.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: mentionText },
      })
      expect(sendMsgRes.ok()).toBeTruthy()

      // ──── User B: Verify mention indicator (@) appears on stream in sidebar ────

      await expect(channelLink.locator("span.text-destructive")).toBeVisible({ timeout: 15000 })

      // ──── User B: Verify activity count badge on Activity link ────

      await expect(actLink.getByText(ACTIVITY_BADGE_COUNT)).toBeVisible({ timeout: 10000 })

      // ──── User B: Navigate to Activity page ────

      await actLink.click()
      await expect(ctxB.page).toHaveURL(new RegExp(`/w/${workspaceId}/activity`))

      // Should see the activity item with actor name and stream context.
      // Scope to the mention row: the feed also lists the member_added row from
      // joining the channel, which references the same #channel — an unscoped
      // getByText(`#${channelSlug}`) would hit a strict-mode violation.
      const mainContent = ctxB.page.getByRole("main")
      const mentionActivity = mainContent.getByRole("link").filter({ hasText: "mentioned you in" })
      await expect(mentionActivity).toBeVisible({ timeout: 10000 })
      await expect(mentionActivity.getByText(`#${channelSlug}`)).toBeVisible()

      // Content preview should include part of the message
      await expect(mentionActivity.getByText(/please review this/)).toBeVisible()

      // ──── User B: Click activity item → navigates to stream ────

      await mentionActivity.click()
      await expect(ctxB.page).toHaveURL(new RegExp(`/w/${workspaceId}/s/${streamId}`))

      // The message should be visible in the stream
      await expect(ctxB.page.getByText(`please review this ${testId}`).first()).toBeVisible({ timeout: 10000 })

      // ──── Verify: Mention indicator cleared after viewing stream ────

      // Wait for backend read-state to settle before asserting sidebar badges.
      await waitForStreamReadState(ctxB.page, workspaceId, streamId)
      await actLink.click()
      await expect(ctxB.page).toHaveURL(new RegExp(`/w/${workspaceId}/activity`))

      // The mention indicator should be gone since stream was read
      await expect(channelLink.locator("span.text-destructive")).not.toBeVisible({ timeout: 10000 })
      await expect(actLink.getByText(ACTIVITY_BADGE_COUNT)).not.toBeVisible({ timeout: 10000 })
    } finally {
      await ctxA.context.close()
      if (ctxB) await ctxB.context.close()
    }
  })
})
