import { test, expect } from "@playwright/test"
import { loginAndCreateWorkspace, createChannel } from "./helpers"

test.describe("Bot Customization", () => {
  test("admin can create bot, generate key, send message, and see the bot icon", async ({ page }) => {
    test.setTimeout(60000)

    const { testId } = await loginAndCreateWorkspace(page, "bot-e2e")
    const channelName = `bot-ch-${testId}`
    await createChannel(page, channelName)

    const url = page.url()
    const workspaceIdMatch = url.match(/\/w\/(ws_[^/]+)/)
    expect(workspaceIdMatch).not.toBeNull()
    const workspaceId = workspaceIdMatch![1]

    const botName = `Test Bot ${testId}`
    const botSlug = `test-bot-${testId}`

    const webClient = { "X-Threa-Client": "web" }
    const createBotRes = await page.request.post(`/api/v1/workspaces/${workspaceId}/bots`, {
      headers: webClient,
      data: { name: botName, slug: botSlug, description: "An E2E test bot" },
    })
    expect(createBotRes.ok()).toBe(true)
    const botBody = (await createBotRes.json()) as { data: { id: string } }
    const botId = botBody.data.id

    await page.goto(`/w/${workspaceId}?ws-settings=bots`)
    const settingsDialog = page.getByRole("dialog")
    await expect(settingsDialog.getByText(botName)).toBeVisible({ timeout: 10000 })

    const createKeyRes = await page.request.post(`/api/v1/workspaces/${workspaceId}/bots/${botId}/keys`, {
      headers: webClient,
      data: { name: `e2e-key-${testId}`, scopes: ["messages:write", "streams:read"] },
    })
    expect(createKeyRes.ok()).toBe(true)
    const keyBody = (await createKeyRes.json()) as { data: { value: string } }
    const keyValue = keyBody.data.value
    expect(keyValue).toMatch(/^threa_bk_/)

    const streamsRes = await page.request.get(`/api/v1/workspaces/${workspaceId}/streams`, {
      headers: { Authorization: `Bearer ${keyValue}` },
    })
    expect(streamsRes.ok()).toBe(true)
    const streamsBody = (await streamsRes.json()) as { data: Array<{ id: string; slug: string | null }> }
    const channel = streamsBody.data.find((s) => s.slug === channelName)
    expect(channel).toBeTruthy()
    const streamId = channel!.id

    const grantRes = await page.request.put(`/api/v1/workspaces/${workspaceId}/bots/${botId}/streams/${streamId}`, {
      headers: webClient,
    })
    expect(grantRes.ok()).toBe(true)

    const messageContent = `Bot message from E2E test ${testId}`
    const sendRes = await page.request.post(`/api/v1/workspaces/${workspaceId}/streams/${streamId}/messages`, {
      headers: {
        Authorization: `Bearer ${keyValue}`,
        "Content-Type": "application/json",
      },
      data: { content: messageContent },
    })
    expect(sendRes.ok()).toBe(true)

    await page.goto(`/w/${workspaceId}`)
    await expect(page.getByRole("link", { name: `#${channelName}` })).toBeVisible({ timeout: 10000 })
    await page.getByRole("link", { name: `#${channelName}` }).click()
    await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 15_000 })

    await page.reload()
    await expect(page.getByRole("heading", { name: `#${channelName}`, level: 1 })).toBeVisible({ timeout: 10000 })

    await expect(page.getByRole("paragraph").filter({ hasText: messageContent })).toBeVisible({ timeout: 10000 })
    await expect(page.getByRole("img", { name: "Bot", exact: true }).first()).toBeVisible()
  })
})
