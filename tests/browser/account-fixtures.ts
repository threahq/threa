import { expect, type Page } from "@playwright/test"
import {
  currentAccount,
  devLogin,
  expectApiOk,
  loginAndCreateWorkspace,
  switchToAllView,
  waitForWorkspaceProvisioned,
  type DevLoginUser,
} from "./helpers"

export interface AccountFixture {
  user: DevLoginUser
  profileName: string
  scratchpadId: string
  scratchpadName: string
  message: string
}

export interface SharedWorkspace {
  workspaceId: string
  a: AccountFixture
  b: AccountFixture
}

export function workspaceIdFrom(page: Page): string {
  const match = page.url().match(/\/w\/([^/?]+)/)
  if (!match) throw new Error(`Could not extract workspaceId from URL: ${page.url()}`)
  return match[1]
}

async function createPrivateScratchpad(page: Page, workspaceId: string, displayName: string): Promise<string> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
    data: { type: "scratchpad", displayName, visibility: "private" },
  })
  await expectApiOk(response, `Create scratchpad ${displayName}`)
  return ((await response.json()) as { stream: { id: string } }).stream.id
}

export async function postMessage(page: Page, workspaceId: string, streamId: string, content: string): Promise<void> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
    data: { streamId, content },
  })
  await expectApiOk(response, "Send message")
}

async function acceptInvitation(page: Page, workspaceId: string): Promise<void> {
  let invitationId: string | null = null
  await expect
    .poll(
      async () => {
        const response = await page.request.get("/api/workspaces")
        if (!response.ok()) return null
        const body = (await response.json()) as { pendingInvitations?: Array<{ id: string; workspaceId: string }> }
        invitationId = body.pendingInvitations?.find((invite) => invite.workspaceId === workspaceId)?.id ?? null
        return invitationId
      },
      { message: "Invitation never reached the control plane", timeout: 30_000, intervals: [200, 500, 1000] }
    )
    .not.toBeNull()

  await expectApiOk(await page.request.post(`/api/invitations/${invitationId}/accept`), "Accept workspace invitation")
  await waitForWorkspaceProvisioned(page, workspaceId)
}

export async function setUpSharedWorkspace(page: Page): Promise<SharedWorkspace> {
  const { testId } = await loginAndCreateWorkspace(page, "acct-a")
  const workspaceId = workspaceIdFrom(page)

  const userA = await currentAccount(page)
  const scratchpadNameA = `a-private-${testId}`
  const scratchpadA = await createPrivateScratchpad(page, workspaceId, scratchpadNameA)
  const messageA = `A only ${testId}`
  await postMessage(page, workspaceId, scratchpadA, messageA)

  const emailB = `acct-b-${testId}@example.com`
  await expectApiOk(
    await page.request.post(`/api/v1/workspaces/${workspaceId}/invitations`, {
      headers: { "X-Threa-Client": "web" },
      data: { emails: [emailB], role: "member" },
    }),
    "Invite account B"
  )

  const userB = await devLogin(page, emailB, `B WorkOS ${testId}`, { intent: "add" })
  await page.goto("/workspaces?accountAdded=1")
  await acceptInvitation(page, workspaceId)
  const profileNameB = `B Profile ${testId}`
  await expectApiOk(
    await page.request.post(`/api/workspaces/${workspaceId}/setup`, {
      data: { name: profileNameB, timezone: "UTC", locale: "en-US" },
    }),
    "Complete account B's workspace setup"
  )
  const scratchpadNameB = `b-private-${testId}`
  const scratchpadB = await createPrivateScratchpad(page, workspaceId, scratchpadNameB)
  const messageB = `B only ${testId}`
  await postMessage(page, workspaceId, scratchpadB, messageB)

  await page.goto(`/w/${workspaceId}`)
  await switchToAllView(page)

  return {
    workspaceId,
    a: {
      user: userA,
      profileName: userA.name,
      scratchpadId: scratchpadA,
      scratchpadName: scratchpadNameA,
      message: messageA,
    },
    b: {
      user: userB,
      profileName: profileNameB,
      scratchpadId: scratchpadB,
      scratchpadName: scratchpadNameB,
      message: messageB,
    },
  }
}

export async function openAccountPicker(page: Page, currentProfileName: string): Promise<void> {
  const sidebar = page.getByRole("navigation", { name: "Sidebar navigation" })
  const dialog = page.getByRole("dialog").filter({ has: page.getByText("Switch account") })
  const loadFailed = dialog.getByText(/Couldn.t load your accounts/)

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const accountButton = sidebar.getByRole("button").filter({ hasText: currentProfileName }).first()
    await expect(accountButton).toBeVisible({ timeout: 20_000 })
    await accountButton.click()

    const switchEntry = page
      .getByRole("menuitem", { name: "Switch account" })
      .or(page.getByRole("button", { name: "Switch account" }))
      .first()
    await expect(switchEntry).toBeVisible({ timeout: 10_000 })
    await switchEntry.click()
    await expect(dialog).toBeVisible({ timeout: 15_000 })

    await expect(dialog.getByLabel("Current account").or(loadFailed)).toBeVisible({ timeout: 15_000 })
    if (!(await loadFailed.isVisible())) return
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })
  }
  throw new Error("The account picker never loaded this browser's accounts")
}

export async function pickAccount(page: Page, email: string): Promise<void> {
  const dialog = page.getByRole("dialog").filter({ has: page.getByText("Switch account") })
  const row = dialog.getByRole("button").filter({ hasText: email }).first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.click()
  await expect(dialog).toHaveCount(0, { timeout: 20_000 })
}
