import { test, expect, type BrowserContext, type Page } from "@playwright/test"
import {
  expectApiOk,
  devJoinStream,
  loginAndCreateWorkspace,
  loginInNewContext,
  waitForWorkspaceProvisioned,
} from "./helpers"

const SEARCH_EMOJI_PLACEHOLDER = "Search emoji..."

function getTimelineMessage(page: Page, messageText: string) {
  return page.getByRole("main").locator(".message-item").filter({ hasText: messageText }).first()
}

function reactionPillOf(messageContainer: ReturnType<typeof getTimelineMessage>, emoji: string) {
  return messageContainer
    .locator("button")
    .filter({ has: messageContainer.page().getByRole("img", { name: emoji, exact: true }) })
    .first()
}

function getReactionSearchInput(page: Page) {
  return page.getByPlaceholder(SEARCH_EMOJI_PLACEHOLDER).last()
}

function getWorkspaceIdFromUrl(page: Page) {
  const match = page.url().match(/\/w\/([^/?]+)/)
  if (!match) {
    throw new Error(`Could not determine workspace ID from URL: ${page.url()}`)
  }
  return match[1]
}

async function waitForTimelineMessage(page: Page, messageText: string, timeout = 10000) {
  const message = getTimelineMessage(page, messageText)
  await expect(message).toBeVisible({ timeout })
  return message
}

async function openReactionPicker(page: Page, messageContainer: ReturnType<typeof getTimelineMessage>) {
  const searchInput = getReactionSearchInput(page)
  if (await searchInput.isVisible()) return searchInput

  for (let attempt = 0; attempt < 3; attempt++) {
    await messageContainer.hover()

    const reactionButton = messageContainer.getByRole("button", { name: "Add reaction" }).first()
    await expect(reactionButton).toBeVisible({ timeout: 15_000 })
    await reactionButton.click()

    try {
      await expect(searchInput).toBeVisible({ timeout: 15_000 })
      return searchInput
    } catch (error) {
      await page.keyboard.press("Escape").catch(() => {})
      if (attempt === 2) {
        throw error
      }
    }
  }

  throw new Error("Failed to open reaction picker")
}

async function waitForEmojiGrid(page: Page) {
  const listbox = page.locator("[role='listbox']").last()
  await expect(listbox).toBeVisible({ timeout: 15_000 })

  const emojiButtons = listbox.locator("button[role='option']")
  await expect.poll(async () => emojiButtons.count(), { timeout: 15_000 }).toBeGreaterThan(0)
  await expect(emojiButtons.first()).toBeVisible({ timeout: 15_000 })

  return { listbox, emojiButtons }
}

async function openReactionPickerGrid(page: Page, messageContainer: ReturnType<typeof getTimelineMessage>) {
  const searchInput = getReactionSearchInput(page)

  for (let attempt = 0; attempt < 3; attempt++) {
    const pickerIsOpen = await searchInput.isVisible().catch(() => false)
    if (!pickerIsOpen) {
      await openReactionPicker(page, messageContainer)
    }

    try {
      const { listbox, emojiButtons } = await waitForEmojiGrid(page)
      return { searchInput, listbox, emojiButtons }
    } catch (error) {
      await page.keyboard.press("Escape").catch(() => {})
      if (attempt === 2) {
        throw error
      }
    }
  }

  throw new Error("Failed to open reaction picker grid")
}

async function setupSingleUserReactionMessage(page: Page, prefix: string, messageText: string) {
  await loginAndCreateWorkspace(page, prefix)

  const workspaceId = getWorkspaceIdFromUrl(page)
  const channelName = `${prefix}-${Date.now().toString(36)}`

  const createStreamRes = await page.request.post(`/api/workspaces/${workspaceId}/streams`, {
    data: { type: "channel", slug: channelName, visibility: "public" },
  })
  await expectApiOk(createStreamRes, "Create reaction test channel")
  const { stream } = (await createStreamRes.json()) as { stream: { id: string } }

  const sendMessageRes = await page.request.post(`/api/workspaces/${workspaceId}/messages`, {
    data: { streamId: stream.id, content: messageText },
  })
  await expectApiOk(sendMessageRes, "Create reaction test message")

  await page.goto(`/w/${workspaceId}/s/${stream.id}`)
  const messageContainer = await waitForTimelineMessage(page, messageText, 10000)

  return { workspaceId, streamId: stream.id, channelName, messageContainer }
}

test.describe("Message Reactions", () => {
  test("should add a reaction via toolbar emoji picker and display pill", async ({ page }) => {
    const testId = Date.now().toString(36)
    const messageText = `Reaction test ${testId}`
    const { messageContainer } = await setupSingleUserReactionMessage(page, "react", messageText)

    const { emojiButtons } = await openReactionPickerGrid(page, messageContainer)

    const emojiButton = emojiButtons.first()
    const emoji = await emojiButton.getByRole("img").getAttribute("aria-label")
    if (!emoji) {
      throw new Error("First emoji option rendered without visible emoji content")
    }
    await emojiButton.click()

    await expect(getReactionSearchInput(page)).not.toBeVisible()

    const reactionPill = reactionPillOf(messageContainer, emoji)
    await expect(reactionPill).toBeVisible({ timeout: 15_000 })
    await expect(reactionPill).toContainText("1")
  })

  test("should show a reaction made offline at once and keep it once it reaches the server", async ({ page }) => {
    test.setTimeout(60000)
    const messageText = `Offline reaction ${Date.now().toString(36)}`
    const { workspaceId, streamId, messageContainer } = await setupSingleUserReactionMessage(
      page,
      "offreact",
      messageText
    )
    const reactionRoute = "**/api/workspaces/*/messages/*/reactions**"
    await page.route(reactionRoute, (route) => route.abort("internetdisconnected"))

    const { emojiButtons } = await openReactionPickerGrid(page, messageContainer)
    const emojiButton = emojiButtons.first()
    const emoji = await emojiButton.getByRole("img").getAttribute("aria-label")
    if (!emoji) throw new Error("First emoji option rendered without visible emoji content")
    await emojiButton.click()

    const reactionPill = reactionPillOf(messageContainer, emoji)
    await expect(reactionPill).toContainText("1", { timeout: 15_000 })
    await page.screenshot({ path: "/tmp/claude/offline-reaction.png" })

    await page.unroute(reactionRoute)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect
      .poll(
        async () => {
          const res = await page.request.get(`/api/workspaces/${workspaceId}/streams/${streamId}/bootstrap`)
          const { data } = (await res.json()) as {
            data: { events: Array<{ eventType: string; payload?: { reactions?: Record<string, string[]> } }> }
          }
          const message = data.events.find((e) => e.eventType === "message_created")
          return Object.keys(message?.payload?.reactions ?? {}).length
        },
        { timeout: 15000 }
      )
      .toBe(1)
    await expect(reactionPillOf(getTimelineMessage(page, messageText), emoji)).toContainText("1")
  })

  test("should show reaction from another user in real-time", async ({ browser }) => {
    test.setTimeout(60000)

    const testId = Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    const userAEmail = `reactor-a-${testId}@example.com`
    const userAName = `Reactor A ${testId}`
    const userBEmail = `reactor-b-${testId}@example.com`
    const userBName = `Reactor B ${testId}`

    const ctxA = await loginInNewContext(browser, userAEmail, userAName)
    let ctxB: { context: BrowserContext; page: Page } | undefined

    try {
      const createWsRes = await ctxA.page.request.post("/api/workspaces", {
        data: { name: `React Test ${testId}`, slug: `react-${testId}` },
      })
      expect(createWsRes.ok()).toBeTruthy()
      const { workspace } = (await createWsRes.json()) as { workspace: { id: string } }
      const workspaceId = workspace.id
      await waitForWorkspaceProvisioned(ctxA.page, workspaceId)

      const channelSlug = `reactions-${testId}`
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

      await devJoinStream(ctxB.page, workspaceId, streamId)

      const messageContent = `React this ${testId}`
      const sendRes = await ctxA.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: messageContent },
      })
      expect(sendRes.ok()).toBeTruthy()
      const { message } = (await sendRes.json()) as { message: { id: string } }

      await ctxB.page.goto(`/w/${workspaceId}/s/${streamId}`)
      const messageContainer = await waitForTimelineMessage(ctxB.page, messageContent)

      const reactRes = await ctxA.page.request.post(`/api/workspaces/${workspaceId}/messages/${message.id}/reactions`, {
        data: { emoji: "👍" },
      })
      expect(reactRes.ok()).toBeTruthy()

      const reactionPill = reactionPillOf(messageContainer, "👍")
      await expect(reactionPill).toBeVisible({ timeout: 10000 })
      await expect(reactionPill).toContainText("1")
    } finally {
      await ctxA.context.close()
      await ctxB?.context.close()
    }
  })

  test("reaction from another user should not trigger unread divider", async ({ browser }) => {
    test.setTimeout(60000)

    const testId = Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    const userAEmail = `unread-a-${testId}@example.com`
    const userAName = `Unread A ${testId}`
    const userBEmail = `unread-b-${testId}@example.com`
    const userBName = `Unread B ${testId}`

    const ctxA = await loginInNewContext(browser, userAEmail, userAName)
    let ctxB: { context: BrowserContext; page: Page } | undefined

    try {
      const createWsRes = await ctxA.page.request.post("/api/workspaces", {
        data: { name: `Unread Test ${testId}`, slug: `unread-${testId}` },
      })
      expect(createWsRes.ok()).toBeTruthy()
      const { workspace } = (await createWsRes.json()) as { workspace: { id: string } }
      const workspaceId = workspace.id
      await waitForWorkspaceProvisioned(ctxA.page, workspaceId)

      const channelSlug = `unread-react-${testId}`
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
      await devJoinStream(ctxB.page, workspaceId, streamId)

      const messageContent = `Unread divider test ${testId}`
      const sendRes = await ctxB.page.request.post(`/api/workspaces/${workspaceId}/messages`, {
        data: { streamId, content: messageContent },
      })
      expect(sendRes.ok()).toBeTruthy()
      const { message } = (await sendRes.json()) as { message: { id: string } }

      await ctxB.page.goto(`/w/${workspaceId}/s/${streamId}`)
      const timelineMessage = ctxB.page
        .getByRole("main")
        .locator(".message-item")
        .filter({ hasText: messageContent })
        .first()
      await expect(timelineMessage).toBeVisible({ timeout: 10000 })

      await ctxB.page.goto(`/w/${workspaceId}`)
      await ctxB.page.waitForURL(`**/w/${workspaceId}`, { timeout: 10000 })

      const reactRes = await ctxA.page.request.post(`/api/workspaces/${workspaceId}/messages/${message.id}/reactions`, {
        data: { emoji: "👍" },
      })
      expect(reactRes.ok()).toBeTruthy()

      await ctxB.page.goto(`/w/${workspaceId}/s/${streamId}`)
      await expect(timelineMessage).toBeVisible({ timeout: 10000 })

      const unreadDivider = ctxB.page.getByRole("main").getByText("New", { exact: true })
      await expect(unreadDivider).not.toBeVisible({ timeout: 15_000 })

      const messageContainer = ctxB.page.getByRole("main").locator(".group").filter({ hasText: messageContent }).first()
      await expect(reactionPillOf(messageContainer, "👍")).toBeVisible({ timeout: 10000 })
    } finally {
      await ctxA.context.close()
      await ctxB?.context.close()
    }
  })
})
