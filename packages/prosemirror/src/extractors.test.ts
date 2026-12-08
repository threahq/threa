import { describe, expect, it } from "bun:test"
import type { JSONContent } from "@threahq/types"
import {
  collectAttachmentReferenceIds,
  collectInlineAttachmentIds,
  collectChannelStreamIds,
  collectDocEmbedIds,
  collectExternalLinkOrigins,
  collectGiphyEmbeds,
  collectLinkUrls,
  collectMemoEmbedIds,
  collectMentionActorRefs,
  collectUnresolvedChannelLinkSlugs,
  collectUnresolvedMentionSlugs,
  mapMentionAndChannelNodes,
  unresolvedTriggersToText,
} from "./extractors"

const mention = (id: string, slug: string, mentionType: string): JSONContent => ({
  type: "mention",
  attrs: { id, slug, mentionType },
})

const channelLink = (id: string, slug: string): JSONContent => ({
  type: "channelLink",
  attrs: { id, slug },
})

const reference = (id: string, status: string = "uploaded"): JSONContent => ({
  type: "attachmentReference",
  attrs: {
    id,
    filename: `${id}.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 1024,
    status,
    imageIndex: null,
    error: null,
  },
})

describe("collectAttachmentReferenceIds", () => {
  it("returns ids in document order across nested blocks", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "see " }, reference("attach_a"), reference("attach_b")],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [reference("attach_c")],
                },
              ],
            },
          ],
        },
      ],
    }

    expect(collectAttachmentReferenceIds(doc)).toEqual(["attach_a", "attach_b", "attach_c"])
  })

  it("filters uploading and error nodes", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            reference("attach_ok", "uploaded"),
            reference("attach_pending", "uploading"),
            reference("attach_failed", "error"),
          ],
        },
      ],
    }

    expect(collectAttachmentReferenceIds(doc)).toEqual(["attach_ok"])
  })
})

describe("collectInlineAttachmentIds", () => {
  it("returns only settled inline-display references, deduped in document order", () => {
    const inline = (id: string, status = "uploaded"): JSONContent => ({
      type: "attachmentReference",
      attrs: { id, status, display: "inline" },
    })
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            reference("attach_pill"),
            inline("attach_a"),
            inline("attach_pending", "uploading"),
            inline("attach_failed", "error"),
            inline("attach_b"),
            inline("attach_a"),
          ],
        },
      ],
    }

    expect(collectInlineAttachmentIds(doc)).toEqual(["attach_a", "attach_b"])
  })
})

describe("collectMentionActorRefs", () => {
  it("derives actorType from the id prefix across user/persona/bot/broadcast", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "hey " },
            mention("usr_alice", "alice", "user"),
            { type: "text", text: " and " },
            mention("persona_system_ariadne", "ariadne", "persona"),
          ],
        },
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [mention("bot_scout", "scout", "bot"), mention("broadcast:here", "here", "broadcast")],
            },
          ],
        },
      ],
    }

    expect(collectMentionActorRefs(doc)).toEqual([
      { actorType: "user", actorId: "usr_alice" },
      { actorType: "persona", actorId: "persona_system_ariadne" },
      { actorType: "bot", actorId: "bot_scout" },
      { actorType: "broadcast", actorId: "broadcast:here" },
    ])
  })

  it("derives the ref from the id even when mentionType disagrees (id is authoritative)", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "mention", attrs: { id: "bot_helper", slug: "helper", mentionType: "user" } }],
        },
      ],
    }

    expect(collectMentionActorRefs(doc)).toEqual([{ actorType: "bot", actorId: "bot_helper" }])
  })

  it("skips unresolved (bare-slug) ids and missing-id nodes", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            mention("ariadne", "ariadne", "persona"),
            { type: "mention", attrs: { slug: "noid", mentionType: "user" } },
            mention("usr_real", "real", "user"),
          ],
        },
      ],
    }

    expect(collectMentionActorRefs(doc)).toEqual([{ actorType: "user", actorId: "usr_real" }])
  })
})

describe("collectChannelStreamIds", () => {
  it("returns stream ids from resolved channelLink nodes across nested blocks", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [channelLink("stream_general", "general"), channelLink("stream_random", "random")],
        },
        {
          type: "blockquote",
          content: [{ type: "paragraph", content: [channelLink("stream_general", "general")] }],
        },
      ],
    }

    expect(collectChannelStreamIds(doc)).toEqual(["stream_general", "stream_random"])
  })

  it("skips unresolved (bare-slug) channel links", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [channelLink("general", "general"), channelLink("stream_real", "real")],
        },
      ],
    }

    expect(collectChannelStreamIds(doc)).toEqual(["stream_real"])
  })
})

describe("collectUnresolvedMentionSlugs", () => {
  it("lowercases and dedupes unresolved mention slugs, excluding resolved and broadcast nodes", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            mention("Ariadne", "Ariadne", "persona"),
            mention("scout", "scout", "bot"),
            mention("usr_resolved", "alreadyresolved", "user"),
            mention("here", "here", "broadcast"),
            mention("channel", "channel", "broadcast"),
          ],
        },
        {
          type: "blockquote",
          content: [{ type: "paragraph", content: [mention("ARIADNE", "ARIADNE", "persona")] }],
        },
      ],
    }

    expect(collectUnresolvedMentionSlugs(doc)).toEqual(["ariadne", "scout"])
  })

  it("collects non-Latin slugs the markdown path produced (no ASCII pattern involved)", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [mention("аріадна", "аріадна", "persona"), mention("研究員", "研究員", "user")],
        },
      ],
    }

    expect(collectUnresolvedMentionSlugs(doc)).toEqual(["аріадна", "研究員"])
  })
})

describe("collectUnresolvedChannelLinkSlugs", () => {
  it("lowercases and dedupes unresolved channel link slugs, excluding resolved ones", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            channelLink("General", "General"),
            channelLink("stream_resolved", "alreadyresolved"),
            channelLink("GENERAL", "GENERAL"),
          ],
        },
      ],
    }

    expect(collectUnresolvedChannelLinkSlugs(doc)).toEqual(["general"])
  })
})

describe("mapMentionAndChannelNodes", () => {
  it("rewrites mention and channelLink attrs returned by fn, leaving other nodes untouched", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "hey " },
            mention("alice", "alice", "user"),
            { type: "text", text: " in " },
            channelLink("general", "general"),
          ],
        },
      ],
    }

    const result = mapMentionAndChannelNodes(doc, (node) => {
      if (node.type === "mention") return { ...node.attrs, id: "usr_alice", mentionType: "user" }
      if (node.type === "channelLink") return { ...node.attrs, id: "stream_general" }
      return undefined
    })

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "hey " },
            { type: "mention", attrs: { id: "usr_alice", slug: "alice", mentionType: "user" } },
            { type: "text", text: " in " },
            { type: "channelLink", attrs: { id: "stream_general", slug: "general" } },
          ],
        },
      ],
    })
  })
})

const linkText = (text: string, href: string, extraMarks: { type: string }[] = []): JSONContent => ({
  type: "text",
  text,
  marks: [{ type: "link", attrs: { href } }, ...extraMarks],
})

describe("collectLinkUrls", () => {
  it("reads the href from a link mark, even when the link is also bold", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [linkText("the PR", "https://github.com/acme/repo/pull/42", [{ type: "bold" }])],
        },
      ],
    }

    expect(collectLinkUrls(doc)).toEqual(["https://github.com/acme/repo/pull/42"])
  })

  it("does not let bold emphasis leak into a bare URL (the markdown-parse bug)", () => {
    // An autolinked URL inside a bold span. Reading the href keeps it clean;
    // a regex over the serialized `**https://example.com**` would capture the
    // trailing `**`.
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [linkText("https://example.com", "https://example.com", [{ type: "bold" }])],
        },
      ],
    }

    expect(collectLinkUrls(doc)).toEqual(["https://example.com"])
  })

  it("excludes custom-protocol links (giphy/memo/attachment/quote)", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [linkText("a gif", "giphy:https://media.giphy.com/abc/giphy.gif?w=1&h=2")],
        },
      ],
    }

    expect(collectLinkUrls(doc)).toEqual([])
  })
})

const giphyEmbed = (giphyUrl: string, attrs: Record<string, unknown> = {}): JSONContent => ({
  type: "giphyEmbed",
  attrs: { giphyUrl, ...attrs },
})

describe("collectGiphyEmbeds", () => {
  it("reads giphy attrs straight from the node, in document order", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [giphyEmbed("https://media.giphy.com/a.gif", { title: "first", width: 2, height: 1 })],
        },
        { type: "paragraph", content: [giphyEmbed("https://media.giphy.com/b.gif")] },
      ],
    }

    expect(collectGiphyEmbeds(doc)).toEqual([
      { giphyUrl: "https://media.giphy.com/a.gif", title: "first", width: 2, height: 1 },
      { giphyUrl: "https://media.giphy.com/b.gif", title: "", width: undefined, height: undefined },
    ])
  })
})

const memoEmbed = (memoId: string, title = "Memo"): JSONContent => ({
  type: "memoEmbed",
  attrs: { memoId, title },
})

describe("collectMemoEmbedIds", () => {
  it("collects nested memo ids in document order", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "see " }, memoEmbed("memo_a", "Auth rewrite")] },
        {
          type: "blockquote",
          content: [{ type: "paragraph", content: [memoEmbed("memo_b")] }],
        },
      ],
    }

    expect(collectMemoEmbedIds(doc)).toEqual(["memo_a", "memo_b"])
  })
})

describe("unresolvedTriggersToText", () => {
  it("turns nodes still carrying a slug id into text, keeping marks and resolved nodes", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            mention("usr_1", "kris", "user"),
            { ...mention("nobody", "nobody", "user"), marks: [{ type: "bold" }] },
            channelLink("stream_1", "general"),
            channelLink("nowhere", "nowhere"),
            mention("broadcast:here", "here", "broadcast"),
          ],
        },
      ],
    }

    expect(unresolvedTriggersToText(doc)).toEqual({
      changed: true,
      contentJson: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              mention("usr_1", "kris", "user"),
              { type: "text", text: "@nobody", marks: [{ type: "bold" }] },
              channelLink("stream_1", "general"),
              { type: "text", text: "#nowhere" },
              mention("broadcast:here", "here", "broadcast"),
            ],
          },
        ],
      },
    })
  })
})

describe("collectDocEmbedIds", () => {
  it("dedupes doc ids in first-seen order, ignoring block pointers and empty ids", () => {
    const docEmbed = (docId: string, blockId?: string): JSONContent => ({
      type: "docEmbed",
      attrs: { docId, blockId: blockId ?? null, title: "T" },
    })
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [docEmbed("stream_a"), docEmbed("stream_a", "blk_1"), docEmbed("stream_b")] },
        { type: "paragraph", content: [docEmbed("stream_a"), docEmbed("stream_a", "blk_1"), docEmbed("")] },
      ],
    }
    expect(collectDocEmbedIds(doc)).toEqual(["stream_a", "stream_b"])
  })
})

describe("collectExternalLinkOrigins", () => {
  const link = (href: string): JSONContent => ({ type: "text", text: "x", marks: [{ type: "link", attrs: { href } }] })

  it("collects distinct http(s) origins, including nested links, ignoring hrefs with no favicon host", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            link("https://example.com/a?b=1"),
            link("mailto:someone@example.com"),
            link("/relative/path"),
            link("attachment:attach_1"),
            link(`https://${"a".repeat(300)}.example/`),
            link("https://EXAMPLE.com/other"),
          ],
        },
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [{ type: "paragraph", content: [link("http://example.com/x")] }] }],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableCell", content: [{ type: "paragraph", content: [link("https://dev.test:8443/p")] }] },
              ],
            },
          ],
        },
      ],
    }
    expect(collectExternalLinkOrigins(doc)).toEqual([
      "https://example.com",
      "http://example.com",
      "https://dev.test:8443",
    ])
  })
})
