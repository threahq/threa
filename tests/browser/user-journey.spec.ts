import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, generateTestId, waitForWorkspaceProvisioned } from "./helpers"

test.describe("User Journey", () => {
  test("should allow new user to sign in, create workspace, create channel, and send message", async ({ page }) => {
    const testId = generateTestId()
    const testEmail = `e2e-${testId}@example.com`
    const testName = `E2E User ${testId}`
    const workspaceName = `E2E Workspace ${testId}`
    const channelName = `test-${testId}`

    let workspaceListRequests = 0
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === "/api/workspaces") {
        workspaceListRequests++
      }
    })

    await page.goto("/")
    await expect(page.getByRole("heading", { name: "Threa" })).toBeVisible()

    await page.getByRole("button", { name: "Sign in with WorkOS" }).click()

    await expect(page.getByRole("heading", { name: "Test Login" })).toBeVisible()
    await expect(page.getByText("Stub auth enabled")).toBeVisible()
    expect(workspaceListRequests).toBe(0)

    await page.getByLabel("Email").fill(testEmail)
    await page.getByLabel("Name").fill(testName)
    await page.getByRole("button", { name: "Sign In" }).click()

    await expect(page.getByRole("heading", { name: `Welcome, ${testName}` })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByPlaceholder("New workspace name")).toBeVisible({ timeout: 10_000 })
    expect(workspaceListRequests).toBeGreaterThan(0)

    await page.getByPlaceholder("New workspace name").fill(workspaceName)
    await page.getByRole("button", { name: "Create Workspace" }).click()
    await page.waitForURL(/\/w\/[^/]+/, { timeout: 10000 })

    const workspaceMatch = page.url().match(/\/w\/([^/?]+)/)
    expect(workspaceMatch).toBeTruthy()
    const workspaceId = workspaceMatch![1]
    await waitForWorkspaceProvisioned(page, workspaceId)
    await page.goto(`/w/${workspaceId}`)

    await expect(page.getByRole("button", { name: "+ New Scratchpad" })).toBeVisible({ timeout: 10000 })
    await expect(page.getByRole("button", { name: "+ New Channel" })).toBeVisible({ timeout: 10000 })

    await page.getByRole("button", { name: "+ New Channel" }).click()
    await page.getByRole("dialog").getByPlaceholder("channel-name").fill(channelName)
    const createChannelButton = page.getByRole("dialog").getByRole("button", { name: "Create Channel" })
    await expect(createChannelButton).toBeEnabled({ timeout: 15_000 })
    await createChannelButton.click()

    await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText("No messages yet")).toBeVisible()

    const messageContent = `Hello from E2E test! ${testId}`
    await page.locator("[contenteditable='true']").click()
    await page.keyboard.type(messageContent)

    await page.getByRole("button", { name: "Send" }).click()

    await expect(page.getByRole("main").getByText(messageContent)).toBeVisible({ timeout: 15_000 })
  })

  test("should navigate to channel when using quick switcher search", async ({ page }) => {
    const { testId } = await loginAndCreateWorkspace(page, "quickswitch")

    const quickSwitchChannel = `qs-test-${testId}`
    await page.getByRole("button", { name: "+ New Channel" }).click()
    await page.getByRole("dialog").getByPlaceholder("channel-name").fill(quickSwitchChannel)
    const createChannelButton = page.getByRole("dialog").getByRole("button", { name: "Create Channel" })
    await expect(createChannelButton).toBeEnabled({ timeout: 15_000 })
    await createChannelButton.click()

    await expect(page.getByRole("heading", { name: `#${quickSwitchChannel}`, level: 1 })).toBeVisible({
      timeout: 15_000,
    })

    await page.getByRole("link", { name: "Drafts" }).click()
    await expect(page.getByRole("heading", { name: "Drafts" })).toBeVisible({ timeout: 15_000 })

    await page.keyboard.press("Meta+k")

    await expect(page.getByRole("tab", { name: "Stream search" })).toBeVisible({ timeout: 15_000 })

    await page.keyboard.type(quickSwitchChannel)

    const quickSwitcherResult = page.getByRole("option", { name: new RegExp(`#${quickSwitchChannel}`) }).first()
    await expect(quickSwitcherResult).toBeVisible({ timeout: 15_000 })
    await quickSwitcherResult.click()

    await expect(page.getByRole("tab", { name: "Stream search" })).not.toBeVisible({ timeout: 15_000 })

    await expect(page.getByRole("heading", { name: `#${quickSwitchChannel}`, level: 1 })).toBeVisible({
      timeout: 10000,
    })
  })
})
