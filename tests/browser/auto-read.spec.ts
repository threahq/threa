import { test, expect, type Page, type Browser } from "@playwright/test"
import {
  loginAndCreateWorkspace,
  loginInNewContext,
  createChannel,
  expectApiOk,
  sendApiOk,
  waitForScrollIdle,
} from "./helpers"

test.describe.configure({ timeout: 120_000 })

function extractIds(page: Page): { workspaceId: string; streamId: string } {
  const url = page.url()
  const workspaceMatch = url.match(/\/w\/([^/]+)/)
  const streamMatch = url.match(/\/s\/([^/?]+)/)
  if (!workspaceMatch || !streamMatch) throw new Error(`Could not extract IDs from URL: ${url}`)
  return { workspaceId: workspaceMatch[1], streamId: streamMatch[1] }
}

async function seedFrom(page: Page, workspaceId: string, streamId: string, count: number, prefix: string, startAt = 1) {
  for (let i = startAt; i < startAt + count; i += 5) {
    const end = Math.min(i + 4, startAt + count - 1)
    await Promise.all(
      Array.from({ length: end - i + 1 }, (_, k) =>
        sendApiOk(
          () =>
            page.request.post(`/api/workspaces/${workspaceId}/messages`, {
              data: { streamId, content: `${prefix} msg-${String(i + k).padStart(3, "0")}` },
            }),
          `Send message ${i + k}`
        )
      )
    )
  }
}

async function serverUnreadCount(page: Page, workspaceId: string, streamId: string): Promise<number> {
  const res = await page.request.get(`/api/workspaces/${workspaceId}/bootstrap`)
  await expectApiOk(res, "Workspace bootstrap")
  const body = (await res.json()) as { data?: { unreadCounts?: Record<string, number> } }
  const counts = body.data?.unreadCounts
  if (!counts) throw new Error(`Bootstrap response missing unreadCounts; keys: ${Object.keys(body).join(",")}`)
  return counts[streamId] ?? 0
}

async function serverActivityCount(page: Page, workspaceId: string, streamId: string): Promise<number> {
  const res = await page.request.get(`/api/workspaces/${workspaceId}/bootstrap`)
  await expectApiOk(res, "Workspace bootstrap")
  const body = (await res.json()) as { data?: { activityCounts?: Record<string, number> } }
  const counts = body.data?.activityCounts
  if (!counts) throw new Error(`Bootstrap response missing activityCounts; keys: ${Object.keys(body).join(",")}`)
  return counts[streamId] ?? 0
}

async function distanceFromBottom(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const el = document.querySelector("[data-suppress-pull-refresh]")
    if (!(el instanceof HTMLElement)) return null
    return el.scrollHeight - el.scrollTop - el.clientHeight
  })
}

async function setUpUnreadChannel(browser: Browser, ownerPage: Page, unreadCount: number) {
  const owner = await loginAndCreateWorkspace(ownerPage, "auto-read")
  const testId = owner.testId
  const prefix = `[${testId}]`

  await createChannel(ownerPage, `autoread-${testId}`)
  const { workspaceId, streamId } = extractIds(ownerPage)

  await expectApiOk(
    await ownerPage.request.patch(`/api/workspaces/${workspaceId}/preferences`, {
      data: { unreadOpenPosition: "marker" },
    }),
    "Set marker preference"
  )

  await seedFrom(ownerPage, workspaceId, streamId, 10, prefix)
  await expect(
    ownerPage
      .getByRole("main")
      .locator(".message-item")
      .filter({ hasText: `${prefix} msg-010` })
  ).toBeVisible({ timeout: 20000 })

  await ownerPage.goto(`/w/${workspaceId}/drafts`)
  await expect(ownerPage).toHaveURL(new RegExp(`/w/${workspaceId}/drafts`))

  const other = await loginInNewContext(browser, `autoread-b-${testId}@example.com`, `AutoRead B ${testId}`)
  await expectApiOk(
    await other.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
      data: { role: "member", name: `AutoRead B ${testId}` },
    }),
    "Second user joins workspace"
  )
  await expectApiOk(
    await other.page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`, { data: {} }),
    "Second user joins the channel"
  )
  let firstUnreadMessageId!: string
  await expect
    .poll(
      async () => {
        const response = await other.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
          data: { streamId, content: `${prefix}-unread msg-001` },
        })
        if (response.status() === 201) {
          const { message } = (await response.json()) as { message: { id: string } }
          firstUnreadMessageId = message.id
        }
        return response.status()
      },
      { timeout: 10000, message: "second user's first post should be accepted after joining" }
    )
    .toBe(201)
  if (unreadCount > 1) await seedFrom(other.page, workspaceId, streamId, unreadCount - 1, `${prefix}-unread`, 2)

  await expect
    .poll(() => serverUnreadCount(ownerPage, workspaceId, streamId), {
      timeout: 10000,
      message: "server should report the seeded unreads",
    })
    .toBeGreaterThanOrEqual(unreadCount)

  return { testId, prefix, workspaceId, streamId, firstUnreadMessageId, otherContext: other.context }
}

test.describe("Timeline auto-read", () => {
  test("a message arriving while viewing at the tail re-marks the stream read", async ({ page, browser }) => {
    const { prefix, workspaceId, streamId, otherContext } = await setUpUnreadChannel(browser, page, 25)
    await page.setViewportSize({ width: 1024, height: 500 })

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    const firstUnread = page
      .getByRole("main")
      .locator(".message-item")
      .filter({ hasText: `${prefix}-unread msg-001` })
      .first()
    await expect(firstUnread).toBeVisible({ timeout: 20000 })

    const scroller = page.locator("[data-suppress-pull-refresh]")
    const box = await scroller.boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + 24)
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, 300)
          await waitForScrollIdle(page, "[data-suppress-pull-refresh]", 3)
          return await distanceFromBottom(page)
        },
        { timeout: 20000, message: "should reach the tail by scrolling" }
      )
      .toBeLessThanOrEqual(1)
    await expect
      .poll(() => serverUnreadCount(page, workspaceId, streamId), {
        timeout: 15000,
        message: "initial read-through should clear the unread count",
      })
      .toBe(0)

    await page.waitForTimeout(3000)
    const late = await otherContext.pages()[0]!.request.post(`/api/workspaces/${workspaceId}/messages`, {
      data: { streamId, content: `${prefix}-late arrival msg-999` },
    })
    await expectApiOk(late, "Late arrival message")
    await expect(
      page
        .getByRole("main")
        .locator(".message-item")
        .filter({ hasText: `${prefix}-late arrival msg-999` })
    ).toBeVisible({ timeout: 15000 })

    await expect
      .poll(() => serverUnreadCount(page, workspaceId, streamId), {
        timeout: 15000,
        message: "arrival while viewing at the tail should re-mark the stream read",
      })
      .toBe(0)

    await otherContext.close()
  })

  test("a caught-up stream trailed by zero-height chrome (reaction) still heals its activity", async ({
    page,
    browser,
  }) => {
    const owner = await loginAndCreateWorkspace(page, "auto-read")
    const testId = owner.testId
    const prefix = `[${testId}]`

    await createChannel(page, `healreact-${testId}`)
    const { workspaceId, streamId } = extractIds(page)
    await expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/notification-level`, {
        data: { notificationLevel: "everything" },
      }),
      "Owner opts into reaction activity"
    )
    await seedFrom(page, workspaceId, streamId, 4, prefix)

    const other = await loginInNewContext(browser, `healreact-b-${testId}@example.com`, `HealReact B ${testId}`)
    await expectApiOk(
      await other.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
        data: { role: "member", name: `HealReact B ${testId}` },
      }),
      "Second user joins workspace"
    )
    await expectApiOk(
      await other.page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`, { data: {} }),
      "Second user joins the channel"
    )

    const targetRes = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
      data: { streamId, content: `${prefix} target msg-005` },
    })
    await expectApiOk(targetRes, "Reaction target message")
    const { message } = (await targetRes.json()) as { message: { id: string } }

    await page.goto(`/w/${workspaceId}/drafts`)
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/drafts`))
    const sidebarName = page
      .locator("a", { hasText: `healreact-${testId}` })
      .locator("span.truncate")
      .first()
    await expect(sidebarName).toBeVisible({ timeout: 15000 })
    const nameBefore = await sidebarName.boundingBox()

    await expect
      .poll(
        async () =>
          (
            await other.page.request.post(`/api/workspaces/${workspaceId}/messages/${message.id}/reactions`, {
              data: { emoji: "👍" },
            })
          ).ok(),
        { timeout: 10000, message: "second user's reaction should be accepted after joining" }
      )
      .toBe(true)

    await expect
      .poll(() => serverActivityCount(page, workspaceId, streamId), {
        timeout: 10000,
        message: "the reaction should create an unread activity for the owner",
      })
      .toBeGreaterThan(0)
    expect(await serverUnreadCount(page, workspaceId, streamId)).toBe(0)
    const sidebarReaction = page.getByRole("img", { name: `HealReact B ${testId} reacted` })
    await expect(sidebarReaction).toBeVisible({ timeout: 10000 })
    expect(await sidebarName.boundingBox(), "the reaction must not shift or shorten the stream name").toEqual(
      nameBefore
    )

    await page.locator("a", { has: sidebarReaction }).click()
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/s/${streamId}`))
    await expect(
      page
        .getByRole("main")
        .locator(".message-item")
        .filter({ hasText: `${prefix} target msg-005` })
    ).toBeVisible({ timeout: 20000 })
    await expect(sidebarReaction).toBeHidden({ timeout: 15000 })

    await expect
      .poll(() => serverActivityCount(page, workspaceId, streamId), {
        timeout: 15000,
        message: "visiting the caught-up stream must heal the reaction activity despite the trailing chrome",
      })
      .toBe(0)
    expect(await serverUnreadCount(page, workspaceId, streamId)).toBe(0)

    await other.context.close()
  })

  test("jump-to-latest skips the unread block — it stays unread (a jump is a gap, not a sweep)", async ({
    page,
    browser,
  }) => {
    const { prefix, workspaceId, streamId, otherContext } = await setUpUnreadChannel(browser, page, 40)
    await page.setViewportSize({ width: 1024, height: 500 })

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(
      page
        .getByRole("main")
        .locator(".message-item")
        .filter({ hasText: `${prefix}-unread msg-001` })
    ).toBeVisible({ timeout: 20000 })

    await expect(page.getByRole("button", { name: "Jump to latest" })).toBeVisible({ timeout: 10000 })
    await page.getByRole("button", { name: "Jump to latest" }).click()
    await expect
      .poll(() => distanceFromBottom(page), { timeout: 10000, message: "jump should land at the tail" })
      .toBeLessThan(60)

    await page.waitForTimeout(3000)
    expect(
      await serverUnreadCount(page, workspaceId, streamId),
      "the block skipped by the jump must stay unread"
    ).toBeGreaterThan(0)

    await otherContext.close()
  })

  test("a small unread run that fits the viewport marks read with no gesture at all", async ({ page, browser }) => {
    const { prefix, workspaceId, streamId, otherContext } = await setUpUnreadChannel(browser, page, 3)
    await page.setViewportSize({ width: 1024, height: 500 })

    await page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(
      page
        .getByRole("main")
        .locator(".message-item")
        .filter({ hasText: `${prefix}-unread msg-003` })
    ).toBeVisible({ timeout: 20000 })

    await expect
      .poll(() => serverUnreadCount(page, workspaceId, streamId), {
        timeout: 15000,
        message: "auto-read should fire with no user gesture when the unreads are all on screen",
      })
      .toBe(0)

    await otherContext.close()
  })

  test("being added to a channel: visiting it dismisses the 'you were added' activity", async ({ page, browser }) => {
    const owner = await loginAndCreateWorkspace(page, "auto-read")
    const testId = owner.testId
    const prefix = `[${testId}]`

    await createChannel(page, `added-${testId}`)
    const { workspaceId, streamId } = extractIds(page)
    await seedFrom(page, workspaceId, streamId, 5, prefix)

    const other = await loginInNewContext(browser, `added-b-${testId}@example.com`, `Added B ${testId}`)
    const joinRes = await other.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
      data: { role: "member", name: `Added B ${testId}` },
    })
    await expectApiOk(joinRes, "Second user joins workspace")
    const joined = (await joinRes.json()) as { user?: { id?: string } }
    if (!joined.user?.id) throw new Error("dev workspace join did not return the joined user")

    await expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/members`, {
        data: { memberId: joined.user.id },
      }),
      "Owner adds second user to the channel"
    )

    const unreadMemberAdded = async () => {
      const res = await other.page.request.get(`/api/workspaces/${workspaceId}/activity?unreadOnly=true`)
      await expectApiOk(res, "Activity feed")
      const body = (await res.json()) as {
        activities?: Array<{ activityType?: string; streamId?: string }>
      }
      return (body.activities ?? []).filter((a) => a.activityType === "member_added" && a.streamId === streamId)
    }
    await expect
      .poll(async () => (await unreadMemberAdded()).length, {
        timeout: 10000,
        message: "the add should create an unread MEMBER_ADDED activity for the channel",
      })
      .toBe(1)
    expect(await serverActivityCount(other.page, workspaceId, streamId)).toBeGreaterThan(0)
    expect(await serverUnreadCount(other.page, workspaceId, streamId)).toBe(0)

    await other.page.goto(`/w/${workspaceId}/s/${streamId}`)
    await expect(
      other.page
        .getByRole("main")
        .locator(".message-item")
        .filter({ hasText: `${prefix} msg-005` })
    ).toBeVisible({ timeout: 20000 })

    await expect
      .poll(async () => (await unreadMemberAdded()).length, {
        timeout: 15000,
        message: "visiting the stream should dismiss the MEMBER_ADDED activity",
      })
      .toBe(0)
    expect(await serverActivityCount(other.page, workspaceId, streamId)).toBe(0)
    expect(await serverUnreadCount(other.page, workspaceId, streamId)).toBe(0)

    await other.context.close()
  })
})
