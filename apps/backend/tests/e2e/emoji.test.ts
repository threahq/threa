/**
 * E2E tests for emoji features:
 * - Emoji list endpoint
 * - Emoji data in workspace bootstrap
 * - Message normalization (raw emoji → shortcode)
 * - Emoji usage tracking
 * - Emoji weights for personalized ordering
 */

import { describe, test, expect } from "bun:test"
import sharp from "sharp"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createScratchpad,
  sendMessage,
  addReaction,
  removeReaction,
  getEmojis,
  getWorkspaceBootstrap,
  uploadCustomEmoji,
  deleteCustomEmoji,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

// Emoji usage weights are computed asynchronously by the outbox listener after
// a message/reaction is persisted. Poll the bootstrap until the expected weights
// land instead of sleeping a fixed interval — a fixed `setTimeout` is racy under
// CI load and was the source of intermittent failures (INV-22).
const waitForEmojiWeights = async (
  client: TestClient,
  workspaceId: string,
  predicate: (weights: Record<string, number>) => boolean,
  { timeoutMs = 5000, intervalMs = 100 }: { timeoutMs?: number; intervalMs?: number } = {}
) => {
  const deadline = Date.now() + timeoutMs
  let bootstrap = await getWorkspaceBootstrap(client, workspaceId)
  while (!predicate(bootstrap.emojiWeights ?? {}) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
    bootstrap = await getWorkspaceBootstrap(client, workspaceId)
  }
  return bootstrap
}

describe("Emoji E2E Tests", () => {
  describe("Message Normalization", () => {
    test("should normalize raw emoji in message content to shortcode", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("msg-normalize"), "Message Normalize Test")
      const workspace = await createWorkspace(client, `Msg Normalize WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      // Send message with raw emoji
      const message = await sendMessage(client, workspace.id, scratchpad.id, "Great job! 👍")

      // Should be stored with shortcode
      expect(message.contentMarkdown).toBe("Great job! :+1:")
    })

    test("should leave unknown emoji unchanged", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("msg-unknown"), "Message Unknown Test")
      const workspace = await createWorkspace(client, `Msg Unknown WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      // Send message with text that looks like emoji but isn't registered
      const message = await sendMessage(client, workspace.id, scratchpad.id, "This is :notarealshortcode: text")

      expect(message.contentMarkdown).toBe("This is :notarealshortcode: text")
    })
  })

  describe("Emoji Usage Tracking", () => {
    test("should track emoji usage from reactions", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("usage-react"), "Usage Reaction Test")
      const workspace = await createWorkspace(client, `Usage React WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      const message = await sendMessage(client, workspace.id, scratchpad.id, "React to this!")
      await addReaction(client, workspace.id, message.id, "❤️")
      await addReaction(client, workspace.id, message.id, "🎉")

      // Wait for the outbox listener to record both reaction emojis
      const bootstrap = await waitForEmojiWeights(
        client,
        workspace.id,
        (weights) => (weights["heart"] ?? 0) >= 1 && (weights["tada"] ?? 0) >= 1
      )

      // Should have tracked heart and tada
      expect(bootstrap.emojiWeights["heart"]).toBeGreaterThanOrEqual(1)
      expect(bootstrap.emojiWeights["tada"]).toBeGreaterThanOrEqual(1)
    })

    test("should have weights persist and accumulate across messages", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("usage-persist"), "Usage Persist Test")
      const workspace = await createWorkspace(client, `Usage Persist WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      // First message
      await sendMessage(client, workspace.id, scratchpad.id, "First 👍")
      const bootstrap1 = await waitForEmojiWeights(client, workspace.id, (weights) => (weights["+1"] ?? 0) >= 1)
      const weight1 = bootstrap1.emojiWeights["+1"] ?? 0

      // Second message — wait until the weight climbs past the first reading
      await sendMessage(client, workspace.id, scratchpad.id, "Second 👍")
      const bootstrap2 = await waitForEmojiWeights(client, workspace.id, (weights) => (weights["+1"] ?? 0) > weight1)
      const weight2 = bootstrap2.emojiWeights["+1"] ?? 0

      // Weight should have increased
      expect(weight2).toBeGreaterThan(weight1)
    })
  })

  describe("Reaction Normalization", () => {
    test("should normalize raw emoji reactions to shortcode", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("react-normalize"), "React Normalize Test")
      const workspace = await createWorkspace(client, `React Normalize WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")

      const message = await sendMessage(client, workspace.id, scratchpad.id, "React to me")
      const updated = await addReaction(client, workspace.id, message.id, "👍")

      // Reaction key should be shortcode format
      expect(updated.reactions).toEqual({ ":+1:": [expect.stringMatching(/^usr_/)] })
    })
  })

  describe("Custom Emoji", () => {
    test("upload, list, serve, react, weigh, delete and still un-react", async () => {
      const client = new TestClient()
      await loginAs(client, testEmail("custom-emoji"), "Custom Emoji Test")
      const workspace = await createWorkspace(client, `Custom Emoji WS ${testRunId}`)
      const scratchpad = await createScratchpad(client, workspace.id, "off")
      const image = await sharp({
        create: { width: 64, height: 64, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } },
      })
        .png()
        .toBuffer()

      const emoji = await uploadCustomEmoji(client, workspace.id, "shipit", image)
      expect(emoji).toMatchObject({ shortcode: "shipit", emoji: ":shipit:", type: "custom" })

      const [listed, bootstrap] = await Promise.all([
        getEmojis(client, workspace.id),
        getWorkspaceBootstrap(client, workspace.id),
      ])
      expect(listed.filter((e) => e.type === "custom")).toEqual([emoji])
      expect(bootstrap.emojis.filter((e) => e.type === "custom")).toEqual([emoji])

      const served = await new TestClient().request("GET", emoji.imageUrl!)
      expect({
        status: served.status,
        contentType: served.headers.get("content-type"),
        cacheControl: served.headers.get("cache-control"),
      }).toEqual({ status: 200, contentType: "image/webp", cacheControl: "public, max-age=31536000, immutable" })

      const message = await sendMessage(client, workspace.id, scratchpad.id, "Ready to go")
      const reacted = await addReaction(client, workspace.id, message.id, ":shipit:")
      expect(reacted.reactions).toEqual({ ":shipit:": [expect.stringMatching(/^usr_/)] })

      const weighted = await waitForEmojiWeights(client, workspace.id, (weights) => (weights["shipit"] ?? 0) >= 1)
      expect(weighted.emojiWeights["shipit"]).toBeGreaterThanOrEqual(1)

      await deleteCustomEmoji(client, workspace.id, emoji.id!)
      const afterDelete = await getWorkspaceBootstrap(client, workspace.id)
      expect(afterDelete.emojis.filter((e) => e.type === "custom")).toEqual([])

      const unreacted = await removeReaction(client, workspace.id, message.id, ":shipit:")
      expect(unreacted.reactions).toEqual({})
    })
  })
})
