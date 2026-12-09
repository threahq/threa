import { test, expect, type Page, type Locator } from "@playwright/test"
import { loginAndCreateWorkspace, loginInNewContext, createChannel, expectApiOk, openPhoneSidebar } from "./helpers"

test.describe.configure({ timeout: 120_000 })

const PHONE = { width: 390, height: 780 }

function extractIds(page: Page): { workspaceId: string; streamId: string } {
  const url = page.url()
  const workspaceMatch = url.match(/\/w\/([^/]+)/)
  const streamMatch = url.match(/\/s\/([^/?]+)/)
  if (!workspaceMatch || !streamMatch) throw new Error(`Could not extract IDs from URL: ${url}`)
  return { workspaceId: workspaceMatch[1], streamId: streamMatch[1] }
}

async function enableInboxSection(page: Page, workspaceId: string): Promise<void> {
  const response = await page.request.patch(`/api/workspaces/${workspaceId}/sidebar-config`, {
    data: {
      basePreset: "all",
      sections: [
        { id: "scratchpads", spec: { kind: "type", streamType: "scratchpad" } },
        { id: "channels", spec: { kind: "type", streamType: "channel" } },
        { id: "dms", spec: { kind: "type", streamType: "dm" } },
        { id: "unread", spec: { kind: "unread" } },
      ],
    },
  })
  await expectApiOk(response, "Enable Inbox sidebar section")
  await page.reload()
}

async function serverUnreadCount(page: Page, workspaceId: string, streamId: string): Promise<number> {
  const res = await page.request.get(`/api/workspaces/${workspaceId}/bootstrap`)
  await expectApiOk(res, "Workspace bootstrap")
  const body = (await res.json()) as { data?: { unreadCounts?: Record<string, number> } }
  const counts = body.data?.unreadCounts
  if (!counts) throw new Error(`Bootstrap response missing unreadCounts; keys: ${Object.keys(body).join(",")}`)
  return counts[streamId] ?? 0
}

function sectionByHeading(page: Page, heading: string): Locator {
  return page.locator("div.mb-4", { has: page.getByRole("heading", { name: heading, level: 3 }) })
}

function sidebarRow(section: Locator, streamId: string): Locator {
  return section.locator(`.reveal-host:has(a[href*="/s/${streamId}"])`)
}

async function isDimmed(row: Locator): Promise<boolean> {
  return (await row.locator(".opacity-60").count()) > 0
}

async function seedUnreadChannel(page: Page, browser: import("@playwright/test").Browser, prefix: string) {
  const owner = await loginAndCreateWorkspace(page, prefix)
  const testId = owner.testId
  const workspaceIdFromCreate = page.url().match(/\/w\/([^/?]+)/)![1]
  await enableInboxSection(page, workspaceIdFromCreate)

  await createChannel(page, `${prefix}-${testId}`)
  const { workspaceId, streamId } = extractIds(page)

  await page.goto(`/w/${workspaceId}/streams`)

  const other = await loginInNewContext(browser, `${prefix}-b-${testId}@example.com`, `${prefix} B ${testId}`)
  await expectApiOk(
    await other.page.request.post(`/api/dev/workspaces/${workspaceId}/join`, {
      data: { role: "member", name: `${prefix} B ${testId}` },
    }),
    "Second user joins workspace"
  )
  await expectApiOk(
    await other.page.request.post(`/api/workspaces/${workspaceId}/streams/${streamId}/join`, { data: {} }),
    "Second user joins the channel"
  )
  await expectApiOk(
    await other.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
      data: { streamId, content: `[${testId}] unread hello` },
    }),
    "Second user posts an unread message"
  )

  await expect
    .poll(() => serverUnreadCount(page, workspaceId, streamId), {
      timeout: 10000,
      message: "server should report the seeded unread",
    })
    .toBeGreaterThan(0)

  return { testId, workspaceId, streamId, otherContext: other.context }
}

test.describe("Inbox sidebar section", () => {
  test("a held row clears from the Inbox on click and returns to its home section", async ({ page, browser }) => {
    const { workspaceId, streamId, otherContext } = await seedUnreadChannel(page, browser, "inbox")

    const inboxRow = sidebarRow(sectionByHeading(page, "Inbox"), streamId)
    await expect(inboxRow).toBeVisible({ timeout: 10000 })
    expect(await isDimmed(inboxRow)).toBe(false)

    await inboxRow.locator("a").click()
    await expect(page).toHaveURL(new RegExp(`/s/${streamId}`))
    await expect
      .poll(() => serverUnreadCount(page, workspaceId, streamId), {
        timeout: 15000,
        message: "auto-read should clear the server unread count",
      })
      .toBe(0)
    await expect(inboxRow).toBeVisible({ timeout: 10000 })
    await expect.poll(() => isDimmed(inboxRow), { timeout: 10000 }).toBe(true)

    await expect(sidebarRow(sectionByHeading(page, "Channels"), streamId)).toHaveCount(0)

    await inboxRow.hover()
    await inboxRow.getByRole("button", { name: "Settle" }).click()
    await expect(sidebarRow(sectionByHeading(page, "Inbox"), streamId)).toHaveCount(0)
    await expect(sectionByHeading(page, "Inbox").getByText("All caught up")).toBeVisible({ timeout: 10000 })
    await expect(sidebarRow(sectionByHeading(page, "Channels"), streamId)).toBeVisible({ timeout: 10000 })

    await page.reload()
    await expect(sidebarRow(sectionByHeading(page, "Inbox"), streamId)).toHaveCount(0)
    await expect(sidebarRow(sectionByHeading(page, "Channels"), streamId)).toBeVisible({ timeout: 10000 })

    await otherContext.close()
  })

  test("the E key clears the open stream from the Inbox, and it stays cleared after a reload", async ({
    page,
    browser,
  }) => {
    const { workspaceId, streamId, otherContext } = await seedUnreadChannel(page, browser, "inbox-ekey")

    const inboxRow = sidebarRow(sectionByHeading(page, "Inbox"), streamId)
    await expect(inboxRow).toBeVisible({ timeout: 10000 })

    await inboxRow.locator("a").click()
    await expect(page).toHaveURL(new RegExp(`/s/${streamId}`))
    await expect
      .poll(() => serverUnreadCount(page, workspaceId, streamId), {
        timeout: 15000,
        message: "auto-read should clear the server unread count",
      })
      .toBe(0)
    await expect.poll(() => isDimmed(inboxRow), { timeout: 10000 }).toBe(true)

    await page.mouse.move(0, 0)
    await expect
      .poll(() =>
        page.evaluate(() => {
          const settled = document.activeElement === document.body
          if (!settled) (document.activeElement as HTMLElement | null)?.blur()
          return settled
        })
      )
      .toBe(true)
    await page.keyboard.press("e")

    await expect(sidebarRow(sectionByHeading(page, "Inbox"), streamId)).toHaveCount(0)
    await expect(sidebarRow(sectionByHeading(page, "Channels"), streamId)).toBeVisible({ timeout: 10000 })

    await page.reload()
    await expect(sidebarRow(sectionByHeading(page, "Inbox"), streamId)).toHaveCount(0)
    await expect(sidebarRow(sectionByHeading(page, "Channels"), streamId)).toBeVisible({ timeout: 10000 })

    await otherContext.close()
  })

  test("Escape settles the open stream once it's read", async ({ page, browser }) => {
    const { workspaceId, streamId, otherContext } = await seedUnreadChannel(page, browser, "inbox-esc")

    const inboxRow = sidebarRow(sectionByHeading(page, "Inbox"), streamId)
    await inboxRow.locator("a").click()
    await expect(page).toHaveURL(new RegExp(`/s/${streamId}`))
    await expect.poll(() => serverUnreadCount(page, workspaceId, streamId), { timeout: 15000 }).toBe(0)
    await expect.poll(() => isDimmed(inboxRow), { timeout: 10000 }).toBe(true)

    await page.mouse.move(0, 0)
    await expect
      .poll(() =>
        page.evaluate(() => {
          const settled = document.activeElement === document.body
          if (!settled) (document.activeElement as HTMLElement | null)?.blur()
          return settled
        })
      )
      .toBe(true)
    await expect(async () => {
      await page.keyboard.press("Escape")
      await expect(sidebarRow(sectionByHeading(page, "Inbox"), streamId)).toHaveCount(0, { timeout: 1000 })
    }).toPass({ timeout: 10000 })
    await expect(sidebarRow(sectionByHeading(page, "Channels"), streamId)).toBeVisible({ timeout: 10000 })

    await otherContext.close()
  })

  test("phone: swiping a held row right settles it", async ({ page: setupPage, browser }) => {
    const { workspaceId, streamId, otherContext } = await seedUnreadChannel(setupPage, browser, "inbox-swipe")
    await sidebarRow(sectionByHeading(setupPage, "Inbox"), streamId).locator("a").click()
    await expect(setupPage).toHaveURL(new RegExp(`/s/${streamId}`))
    await expect.poll(() => serverUnreadCount(setupPage, workspaceId, streamId), { timeout: 15000 }).toBe(0)

    const storageState = await setupPage.context().storageState()
    const context = await browser.newContext({ storageState, hasTouch: true, viewport: PHONE })
    const page = await context.newPage()
    await page.goto(setupPage.url())

    await openPhoneSidebar(page)

    const inboxRow = sidebarRow(sectionByHeading(page, "Inbox"), streamId)
    await expect(inboxRow).toBeVisible({ timeout: 10000 })

    const link = inboxRow.locator("a")
    const box = (await link.boundingBox())!
    const y = box.y + box.height / 2
    const at = (x: number) => ({ identifier: 1, clientX: x, clientY: y })
    await link.dispatchEvent("touchstart", { touches: [at(box.x + 20)], changedTouches: [at(box.x + 20)] })
    for (const x of [box.x + 40, box.x + 80, box.x + 120, box.x + 160]) {
      await link.dispatchEvent("touchmove", { touches: [at(x)], changedTouches: [at(x)] })
    }
    await link.dispatchEvent("touchend", { touches: [], changedTouches: [at(box.x + 160)] })

    await expect(sidebarRow(sectionByHeading(page, "Inbox"), streamId)).toHaveCount(0)
    await expect(sidebarRow(sectionByHeading(page, "Channels"), streamId)).toBeVisible({ timeout: 10000 })

    await context.close()
    await otherContext.close()
  })
})
