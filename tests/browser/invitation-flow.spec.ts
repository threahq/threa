import { test, expect } from "@playwright/test"
import { generateTestId, expectApiOk, waitForWorkspaceProvisioned } from "./helpers"

test.describe("Invitation Flow", () => {
  test("invited user can sign in and accept the invitation", async ({ page, browser }) => {
    test.setTimeout(60000)

    const testId = generateTestId()
    const userAEmail = `inviter-${testId}@example.com`
    const userAName = `Inviter ${testId}`
    const userBEmail = `invitee-${testId}@example.com`
    const userBName = `Invitee ${testId}`
    const workspaceName = `Inv WS ${testId}`

    const loginRes = await page.request.post("/api/dev/login", {
      data: { email: userAEmail, name: userAName },
    })
    await expectApiOk(loginRes, "User A login")

    const createWsRes = await page.request.post("/api/workspaces", {
      data: { name: workspaceName },
    })
    await expectApiOk(createWsRes, "Workspace creation")
    const createWsBody = (await createWsRes.json()) as { workspace: { id: string } }
    const workspaceId = createWsBody.workspace.id

    await waitForWorkspaceProvisioned(page, workspaceId)

    const webClient = { "X-Threa-Client": "web" }
    const inviteRes = await page.request.post(`/api/v1/workspaces/${workspaceId}/invitations`, {
      headers: webClient,
      data: { emails: [userBEmail], role: "member" },
    })
    await expectApiOk(inviteRes, "Send invitation")
    const inviteBody = (await inviteRes.json()) as { data: { sent: unknown[]; skipped: unknown[] } }
    expect(inviteBody.data.sent).toHaveLength(1)
    expect(inviteBody.data.skipped).toHaveLength(0)

    await expect
      .poll(
        async () => {
          const listRes = await page.request.get(`/api/v1/workspaces/${workspaceId}/invitations`, {
            headers: webClient,
          })
          if (!listRes.ok()) return false
          const body = (await listRes.json()) as { data: Array<{ status: string }> }
          return body.data.some((inv) => inv.status === "pending")
        },
        { message: "Invitation not found in pending state", timeout: 15_000 }
      )
      .toBe(true)

    await page.waitForTimeout(2000)

    const contextB = await browser.newContext()
    const pageB = await contextB.newPage()

    const loginBRes = await pageB.request.post("/api/dev/login", {
      data: { email: userBEmail, name: userBName },
    })
    await expectApiOk(loginBRes, "User B login")

    await pageB.goto("/workspaces")

    const acceptButton = pageB.getByRole("button", { name: "Accept" })
    await expect(acceptButton).toBeVisible({ timeout: 10000 })
    await expect(pageB.getByText(workspaceName)).toBeVisible()

    await acceptButton.click()

    await pageB.waitForURL(`**/w/${workspaceId}/setup`, { timeout: 10000 })

    const displayNameInput = pageB.getByLabel("Display name")
    const completeSetupButton = pageB.getByRole("button", { name: "Complete Setup" })

    await expect(displayNameInput).toBeVisible({ timeout: 10000 })

    if ((await displayNameInput.inputValue().catch(() => "")).trim().length === 0) {
      await displayNameInput.fill(userBName)
    }

    const displaySlugInput = pageB.getByLabel("Display slug")
    if (!(await completeSetupButton.isEnabled().catch(() => false))) {
      await displayNameInput.fill(userBName)
      await displaySlugInput.fill("")
    }

    await expect.poll(() => completeSetupButton.isEnabled().catch(() => false), { timeout: 20000 }).toBe(true)
    await completeSetupButton.click()

    await expect(pageB.getByText(workspaceName)).toBeVisible({ timeout: 10000 })

    await contextB.close()
  })
})
