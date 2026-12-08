import { beforeEach, describe, expect, it } from "vitest"
import type { JSONContent } from "@threahq/types"
import type { CachedEvent } from "@/db"
import { deriveStreamContext } from "./derive"
import type { LinkContextItem, PullRequestContextItem, ThreadContextItem } from "./types"

let seq = 0
beforeEach(() => {
  seq = 0
})

/** A one-paragraph doc whose text nodes carry `link` marks for each URL. */
function linkDoc(...urls: string[]): JSONContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: urls.map((url) => ({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] })),
      },
    ],
  }
}

function messageEvent(createdAt: string, payload: Record<string, unknown>): CachedEvent {
  seq += 1
  return {
    id: `evt_${seq}`,
    workspaceId: "ws_1",
    streamId: "stream_1",
    sequence: String(seq),
    _sequenceNum: seq,
    eventType: "message_created",
    payload: { messageId: `msg_${seq}`, contentMarkdown: "", ...payload },
    actorId: "usr_1",
    actorType: "user",
    createdAt,
    _cachedAt: 0,
  }
}

describe("deriveStreamContext", () => {
  it("splits a PR URL into a state-colored pull_request item and keeps other body links as links", () => {
    const events = [
      messageEvent("2026-06-23T10:00:00.000Z", {
        contentJson: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "see " },
                {
                  type: "text",
                  text: "the PR",
                  marks: [{ type: "link", attrs: { href: "https://github.com/acme/repo/pull/42" } }],
                },
                { type: "text", text: " and https://example.com/docs" },
              ],
            },
          ],
        },
        linkPreviews: [
          {
            id: "lp_1",
            url: "https://github.com/acme/repo/pull/42",
            title: "Fix the thing",
            description: null,
            imageUrl: null,
            faviconUrl: "https://github.com/favicon.ico",
            siteName: "GitHub",
            contentType: "website",
            previewType: "github_pr",
            previewData: {
              type: "github_pr",
              url: "https://github.com/acme/repo/pull/42",
              data: { title: "Fix the thing", number: 42, state: "merged" },
            },
            position: 0,
          },
        ],
      }),
    ]

    const { items, counts } = deriveStreamContext(events)
    expect(counts).toMatchObject({ pull_request: 1, link: 1 })

    const pr = items.find((i): i is PullRequestContextItem => i.category === "pull_request")
    expect(pr).toMatchObject({
      key: "pull_request:https://github.com/acme/repo/pull/42",
      url: "https://github.com/acme/repo/pull/42",
      owner: "acme",
      repo: "repo",
      number: 42,
      title: "Fix the thing",
      state: "merged",
      sourceMessageId: "msg_1",
      refCount: 1,
    })

    // The plain-text URL in the body with no preview still surfaces.
    const bare = items.find((i): i is LinkContextItem => i.category === "link" && i.url.includes("example.com"))
    expect(bare?.title).toBeNull()
    expect(bare?.badge).toBeNull()
  })

  it("dedups a repeated link by URL, keeps the newest occurrence, and counts refs", () => {
    const events = [
      messageEvent("2026-06-23T09:00:00.000Z", {
        contentJson: linkDoc("https://example.com/page/"),
      }),
      messageEvent("2026-06-23T11:00:00.000Z", {
        contentJson: linkDoc("https://example.com/page"),
      }),
    ]

    const links = deriveStreamContext(events).items.filter((i): i is LinkContextItem => i.category === "link")
    expect(links).toHaveLength(1)
    expect(links[0].refCount).toBe(2)
    // Trailing-slash difference collapses; the newest message wins the origin.
    expect(links[0].sourceMessageId).toBe("msg_2")
  })

  it("derives threads from messages with replies and orders by last reply", () => {
    const events = [
      messageEvent("2026-06-23T10:00:00.000Z", {
        contentMarkdown: "Parent message",
        threadId: "stream_thread_1",
        replyCount: 3,
        threadSummary: {
          lastReplyAt: "2026-06-23T12:00:00.000Z",
          participants: [],
          latestReply: { messageId: "msg_r", actorId: "usr_2", actorType: "user", contentMarkdown: "latest reply" },
        },
      }),
    ]
    const thread = deriveStreamContext(events).items.find((i): i is ThreadContextItem => i.category === "thread")
    expect(thread?.threadId).toBe("stream_thread_1")
    expect(thread?.replyCount).toBe(3)
    expect(thread?.lastReplyPreview).toBe("latest reply")
    expect(thread?.createdAt).toBe("2026-06-23T12:00:00.000Z")
  })
})
