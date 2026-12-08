import { describe, expect, it } from "vitest"
import {
  appendMessage,
  resolveTag,
  resolveRewrapTag,
  formatTitle,
  formatBody,
  isStreamOnScreen,
  isViewingStream,
  resolveActions,
  resolvePushActionLimit,
  resolveClickedAction,
  planNotificationAction,
  withNotificationActionFailure,
  countNotifiedMessages,
  resolveLatestMessageId,
  type NotificationMessage,
} from "./sw-notification-format"

describe("resolveLatestMessageId", () => {
  it("advances to each new message", () => {
    expect(resolveLatestMessageId(undefined, { activityType: "message", messageId: "msg_1" })).toBe("msg_1")
    expect(
      resolveLatestMessageId(
        { messageId: "msg_1", latestMessageId: "msg_1" },
        { activityType: "message", messageId: "msg_2" }
      )
    ).toBe("msg_2")
  })

  it("keeps the newer message when a reaction to an older one joins the card", () => {
    expect(
      resolveLatestMessageId(
        { messageId: "msg_1", latestMessageId: "msg_2" },
        { activityType: "reaction", messageId: "msg_0" }
      )
    ).toBe("msg_2")
  })
})

describe("resolveTag", () => {
  it("returns the workspace-scoped stream key for message activity", () => {
    expect(resolveTag("ws_1", "stream_123", "message")).toBe("ws_1/stream_123")
  })

  it("should give the same stream id a different tag in each workspace when a copied stream pushes in both", () => {
    expect({
      message: [resolveTag("ws_a", "stream_1"), resolveTag("ws_b", "stream_1")],
      mention: [resolveTag("ws_a", "stream_1", "mention"), resolveTag("ws_b", "stream_1", "mention")],
    }).toEqual({
      message: ["ws_a/stream_1", "ws_b/stream_1"],
      mention: ["ws_a/stream_1:mention", "ws_b/stream_1:mention"],
    })
  })
})

describe("resolveRewrapTag", () => {
  it("should give the same stream id a different rewrap tag in each workspace when both need an unlock", () => {
    expect([resolveRewrapTag("ws_a", "stream_1"), resolveRewrapTag("ws_b", "stream_1")]).toEqual([
      "rewrap:ws_a/stream_1",
      "rewrap:ws_b/stream_1",
    ])
  })
})

describe("isStreamOnScreen", () => {
  const ORIGIN = "https://app.threa.io"
  const OTHER_URL = `${ORIGIN}/w/ws_a/saved`

  it("should suppress a push when its stream is registered visible under the push's workspace", () => {
    expect(isStreamOnScreen([OTHER_URL], new Set(["ws_a/stream_1"]), "ws_a", "stream_1")).toBe(true)
  })

  it("should not suppress ws_b's push when only ws_a's copy of the same stream id is visible", () => {
    expect(isStreamOnScreen([OTHER_URL], new Set(["ws_a/stream_1"]), "ws_b", "stream_1")).toBe(false)
  })

  it("should suppress a push when a focused window's URL is on the stream", () => {
    expect(isStreamOnScreen([`${ORIGIN}/w/ws_a/s/stream_1`], new Set(), "ws_a", "stream_1")).toBe(true)
  })
})

describe("isViewingStream", () => {
  const ORIGIN = "https://app.threa.io"

  it("matches a window viewing the same workspace + stream", () => {
    expect(isViewingStream(`${ORIGIN}/w/ws_1/s/stream_1`, "ws_1", "stream_1")).toBe(true)
  })

  it("does not match the same stream id in a different workspace", () => {
    expect(isViewingStream(`${ORIGIN}/w/ws_2/s/stream_1`, "ws_1", "stream_1")).toBe(false)
  })
})

describe("appendMessage", () => {
  it("caps at 5 messages, dropping oldest", () => {
    const existing: NotificationMessage[] = Array.from({ length: 5 }, (_, i) => ({
      authorName: `User${i}`,
      contentPreview: `msg${i}`,
    }))
    const result = appendMessage(existing, { authorName: "New", contentPreview: "latest" })
    expect(result).toHaveLength(5)
    expect(result[0].authorName).toBe("User1")
    expect(result[4]).toEqual({ authorName: "New", contentPreview: "latest" })
  })
})

describe("formatTitle", () => {
  it("titles a doc mention as a mention in the doc", () => {
    expect(formatTitle([{ authorName: "Alice", contentPreview: "Ping" }], "Rotation plan", "doc_mention")).toBe(
      "Mentioned in Rotation plan"
    )
  })

  it("single message with stream name", () => {
    const messages: NotificationMessage[] = [{ authorName: "Alice", contentPreview: "hey" }]
    expect(formatTitle(messages, "#general")).toBe("#general")
  })

  it("multiple messages with stream name", () => {
    const messages: NotificationMessage[] = [
      { authorName: "Alice", contentPreview: "first" },
      { authorName: "Bob", contentPreview: "second" },
      { authorName: "Carol", contentPreview: "third" },
    ]
    expect(formatTitle(messages, "#general")).toBe("#general · 3 new messages")
  })
})

describe("formatBody", () => {
  it("single message with author and preview", () => {
    const messages: NotificationMessage[] = [{ authorName: "Alice", contentPreview: "hello team" }]
    expect(formatBody(messages)).toBe("Alice: hello team")
  })

  it("lists the newest message first so the collapsed banner shows it", () => {
    const messages: NotificationMessage[] = [
      { authorName: "Alice", contentPreview: "hello" },
      { authorName: "Bob", contentPreview: "world" },
      { authorName: "Carol", contentPreview: "latest" },
    ]
    expect(formatBody(messages)).toBe("Carol: latest\nBob: world\nAlice: hello")
  })

  it("truncates long previews at 80 chars", () => {
    const longPreview = "a".repeat(100)
    const messages: NotificationMessage[] = [{ authorName: "Alice", contentPreview: longPreview }]
    const body = formatBody(messages)
    // "Alice: " + 79 chars + "…" = within limit
    expect(body).toBe(`Alice: ${"a".repeat(79)}…`)
  })

  it("formats a reaction with author, emoji, and preview", () => {
    const messages: NotificationMessage[] = [{ authorName: "Pierre", contentPreview: "ship it", emoji: "🫡" }]
    expect(formatBody(messages)).toBe('Pierre reacted 🫡 to "ship it"')
  })

  it("mixes reaction and message lines in a grouped body", () => {
    const messages: NotificationMessage[] = [
      { authorName: "Alice", contentPreview: "hello" },
      { authorName: "Pierre", contentPreview: "hello", emoji: "🫡" },
    ]
    expect(formatBody(messages)).toBe('Pierre reacted 🫡 to "hello"\nAlice: hello')
  })
})

describe("resolveActions", () => {
  it("defaults to mark read and a 5m reminder for a message", () => {
    expect(resolveActions("message", {})).toEqual([
      { action: "mark_read", title: "Mark read" },
      { action: "remind", title: "Remind me in 5m" },
    ])
  })

  it("follows the user's slots, duration, and quick reaction", () => {
    expect(
      resolveActions("message", { pushActions: ["react", "remind"], pushReminderMinutes: 120, pushQuickReaction: "🎉" })
    ).toEqual([
      { action: "react", title: "🎉" },
      { action: "remind", title: "Remind me in 2h" },
    ])
  })

  it("drops the reaction button on a reaction push, since the message is the reader's own", () => {
    expect(resolveActions("reaction", { pushActions: ["mark_read", "react"] })).toEqual([
      { action: "mark_read", title: "Mark read" },
    ])
  })
})

const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36"
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"

describe("resolveClickedAction", () => {
  const card = [{ action: "mark_read" }]

  it("keeps an id the card actually rendered", () => {
    expect(resolveClickedAction("mark_read", card, MAC_UA)).toBe("mark_read")
  })

  it("drops an id the card never carried, so a misrelayed tap still opens the app", () => {
    expect(resolveClickedAction("remind", card, MAC_UA)).toBe("")
    expect(resolveClickedAction("remind", [], MAC_UA)).toBe("")
  })

  it("reads any press as a body tap on Android, including a card the old worker rendered", () => {
    expect(resolveClickedAction("mark_read", card, ANDROID_UA)).toBe("")
  })
})

describe("resolvePushActionLimit", () => {
  const android = ANDROID_UA
  const mac = MAC_UA

  it("renders no buttons on Android, where the pressed one cannot be identified", () => {
    expect([android, mac].map(resolvePushActionLimit)).toEqual([0, 2])
  })
})

describe("planNotificationAction", () => {
  const data = { workspaceId: "ws_1", streamId: "stream_1", messageId: "msg_oldest", latestMessageId: "msg_newest" }

  it("marks the stream read through the newest message of the card", () => {
    expect(planNotificationAction("mark_read", data)).toEqual({
      url: "/api/workspaces/ws_1/streams/stream_1/read",
      body: { lastMessageId: "msg_newest" },
    })
  })

  it("reacts to the newest message of the card with the user's quick reaction", () => {
    expect(planNotificationAction("react", { ...data, pushQuickReaction: "🎉" })).toEqual({
      url: "/api/workspaces/ws_1/messages/msg_newest/reactions",
      body: { emoji: "🎉" },
    })
    expect(planNotificationAction("react", data)?.body).toEqual({ emoji: "👍" })
  })

  it("saves the newest message with a reminder the configured minutes ahead", () => {
    const now = Date.UTC(2026, 8, 14, 12, 0, 0)
    expect(planNotificationAction("remind", { ...data, pushReminderMinutes: 30 }, now)).toEqual({
      url: "/api/workspaces/ws_1/saved",
      body: { messageId: "msg_newest", remindAt: "2026-09-14T12:30:00.000Z" },
    })
    expect(planNotificationAction("remind", data, now)?.body.remindAt).toBe("2026-09-14T12:05:00.000Z")
  })
})

describe("countNotifiedMessages", () => {
  it("sums the messages behind every card and ignores cards without any", () => {
    expect(
      countNotifiedMessages([{ messages: [{}, {}, {}] }, { messages: [{}] }, { kind: "call_ring" } as never, undefined])
    ).toBe(4)
  })
})

describe("notification action failure", () => {
  it("tags the deep link with the failed action and its reason, keeping the existing query", () => {
    expect(withNotificationActionFailure("/w/ws_1/s/stream_1?m=msg_1", "mark_read", "http 401")).toBe(
      "/w/ws_1/s/stream_1?m=msg_1&notify_failed=mark_read%3Ahttp+401"
    )
  })
})
