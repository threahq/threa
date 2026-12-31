import { test, expect, type Page } from "@playwright/test"
import { AuthErrorCodes } from "../../packages/types/src/constants"
import { expectApiOk } from "./helpers"
import {
  openAccountPicker,
  pickAccount,
  postMessage,
  setUpSharedWorkspace,
  type AccountFixture,
} from "./account-fixtures"

test.describe.configure({ timeout: 240_000 })

async function expectAccountOwnsWorkspace(page: Page, present: AccountFixture, absent: AccountFixture) {
  const sidebar = page.getByRole("navigation", { name: "Sidebar navigation" })
  await expect(sidebar.getByRole("button").filter({ hasText: present.profileName })).not.toHaveCount(0, {
    timeout: 30_000,
  })
  await expect(sidebar.getByRole("link", { name: present.scratchpadName })).not.toHaveCount(0, { timeout: 30_000 })
  await expect(sidebar.getByRole("button").filter({ hasText: absent.profileName })).toHaveCount(0)
  await expect(page.getByRole("link", { name: absent.scratchpadName })).toHaveCount(0)
  await expect(page.getByText(absent.message)).toHaveCount(0)
}

async function expectLandedOffOutgoingStream(page: Page, workspaceId: string, outgoing: AccountFixture) {
  await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}(?:[/?#]|$)`), { timeout: 30_000 })
  await expect(page).not.toHaveURL(new RegExp(outgoing.scratchpadId))
}

async function openScratchpad(page: Page, account: AccountFixture) {
  await page.getByRole("link", { name: account.scratchpadName }).first().click()
  await expect(page.getByRole("main").getByText(account.message).first()).toBeVisible({ timeout: 30_000 })
}

test.describe("Account switch — two accounts sharing a workspace", () => {
  test("an explicit switch swaps identity, sidebar and stream content, and back again", async ({ page }) => {
    const { workspaceId, a, b } = await setUpSharedWorkspace(page)

    await expectAccountOwnsWorkspace(page, b, a)
    await openScratchpad(page, b)

    await openAccountPicker(page, b.profileName)
    const dialog = page.getByRole("dialog").filter({ has: page.getByText("Switch account") })
    await expect(dialog.getByText(b.profileName)).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByText(a.profileName)).toBeVisible()
    await expect(dialog.getByText(b.user.name)).toHaveCount(0)

    await pickAccount(page, a.user.email)
    await expectLandedOffOutgoingStream(page, workspaceId, b)
    await expectAccountOwnsWorkspace(page, a, b)
    await openScratchpad(page, a)

    let releaseSend = () => {}
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve
    })
    await page.route("**/api/workspaces/*/messages", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue()
        return
      }
      await sendGate
      await route.continue()
    })

    const optimisticText = `optimistic from A ${a.scratchpadName}`
    const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
    await expect(composer).toBeVisible({ timeout: 20_000 })
    await composer.click()
    await page.keyboard.type(optimisticText)
    await page.keyboard.press("Enter")

    const optimisticRow = page.locator("[data-author-name]").filter({ hasText: optimisticText }).first()
    await expect(optimisticRow).toHaveAttribute("data-author-name", a.profileName, { timeout: 20_000 })

    releaseSend()
    await expect(optimisticRow).toHaveAttribute("data-author-name", a.profileName, { timeout: 30_000 })
    await page.unroute("**/api/workspaces/*/messages")

    await openAccountPicker(page, a.profileName)
    await pickAccount(page, b.user.email)
    await expectLandedOffOutgoingStream(page, workspaceId, a)
    await expectAccountOwnsWorkspace(page, b, a)
    await expect(page.getByText(optimisticText)).toHaveCount(0)
    await openScratchpad(page, b)
  })

  test("a send still in flight when the account switches stays with the account that composed it", async ({ page }) => {
    const { workspaceId, a, b } = await setUpSharedWorkspace(page)

    await expectAccountOwnsWorkspace(page, b, a)

    const channelSlug = `shared-${Date.now().toString(36)}`
    const created = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
      data: { type: "channel", slug: channelSlug, visibility: "public" },
    })
    await expectApiOk(created, "Create shared channel")
    const channelId = ((await created.json()) as { stream: { id: string } }).stream.id
    const seedText = `shared seed ${channelSlug}`
    await postMessage(page, workspaceId, channelId, seedText)

    await openAccountPicker(page, b.profileName)
    await pickAccount(page, a.user.email)
    await expectAccountOwnsWorkspace(page, a, b)
    await expectApiOk(
      await page.request.post(`/api/workspaces/${workspaceId}/streams/${channelId}/join`),
      "Join the shared channel as A"
    )

    const openChannel = async (): Promise<void> => {
      await page.goto(`/w/${workspaceId}/s/${channelId}`)
      await expect(page.getByRole("main").getByText(seedText).first()).toBeVisible({ timeout: 30_000 })
    }
    await openChannel()
    await expectAccountOwnsWorkspace(page, a, b)

    let releaseSend = () => {}
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve
    })
    await page.route("**/api/workspaces/*/messages", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue()
        return
      }
      await sendGate
      await route.continue()
    })

    const strandedText = `stranded send from A ${channelSlug}`
    const composer = page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
    await expect(composer).toBeVisible({ timeout: 20_000 })
    await composer.click()
    const sendStarted = page.waitForRequest(
      (request) => request.method() === "POST" && request.url().endsWith("/messages")
    )
    await page.keyboard.type(strandedText)
    await page.keyboard.press("Enter")
    await expect(page.locator("[data-author-name]").filter({ hasText: strandedText }).first()).toBeVisible({
      timeout: 20_000,
    })
    await sendStarted

    await openAccountPicker(page, a.profileName)
    await pickAccount(page, b.user.email)
    await expectAccountOwnsWorkspace(page, b, a)

    const refused = page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().includes("/messages"),
      { timeout: 30_000 }
    )
    releaseSend()
    const refusal = await refused
    expect({ status: refusal.status(), code: (await refusal.json()).code }).toEqual({
      status: 409,
      code: AuthErrorCodes.ACCOUNT_MISMATCH,
    })

    await openChannel()
    await page.waitForTimeout(3_000)
    await expect(page.getByText(strandedText)).toHaveCount(0)

    await openAccountPicker(page, b.profileName)
    await pickAccount(page, a.user.email)
    await expectAccountOwnsWorkspace(page, a, b)
    await openChannel()
    await expect(page.locator("[data-author-name]").filter({ hasText: strandedText }).first()).toHaveAttribute(
      "data-author-name",
      a.profileName,
      { timeout: 30_000 }
    )

    const strandedCopies = async (): Promise<number> => {
      const response = await page.request.get(`/api/workspaces/${workspaceId}/streams/${channelId}/events?limit=100`)
      if (!response.ok()) return -1
      const body = (await response.json()) as { events: Array<{ payload?: { contentMarkdown?: string } }> }
      return body.events.filter((event) => event.payload?.contentMarkdown?.includes(strandedText)).length
    }
    await expect
      .poll(strandedCopies, {
        message: "The send A composed never reached the server after switching back",
        timeout: 30_000,
        intervals: [200, 500, 1000],
      })
      .toBe(1)
    await page.waitForTimeout(2_000)
    expect(await strandedCopies()).toBe(1)
  })
})
