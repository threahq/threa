import { describe, expect, it } from "vitest"
import type { JSONContent, ReferenceAudience } from "@threahq/types"
import {
  collectComposerReferences,
  exposingAudiences,
  resolveSendWarning,
  type ComposerReference,
} from "./reference-audience"

const ORIGIN = window.location.origin

function audience(streamId: string, count: number): ReferenceAudience {
  return { streamId, count, sampleUserIds: [] }
}

describe("collectComposerReferences", () => {
  it("collects shares, cross-stream quotes and in-app links, skipping same-stream quotes, private quotes and conversation links", () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "sharedMessage", attrs: { messageId: "msg_1", streamId: "stream_s" } },
        { type: "quoteReply", attrs: { messageId: "msg_2", streamId: "stream_target" } },
        { type: "quoteReply", attrs: { messageId: "msg_3", streamId: "stream_q" } },
        { type: "quoteReply", attrs: { messageId: "msg_5", streamId: "stream_p", private: true } },
        {
          type: "paragraph",
          content: [
            { type: "inAppLink", attrs: { url: "x", streamId: "stream_l", messageId: null } },
            {
              type: "text",
              text: "msg",
              marks: [{ type: "link", attrs: { href: `${ORIGIN}/w/ws_1/s/stream_m?m=msg_4` } }],
            },
            {
              type: "text",
              text: "chan",
              marks: [{ type: "link", attrs: { href: `${ORIGIN}/w/ws_1/s/stream_c` } }],
            },
            {
              type: "text",
              text: "conv",
              marks: [{ type: "link", attrs: { href: `${ORIGIN}/w/ws_1/board?panel=conv:conv_1` } }],
            },
            { type: "text", text: "web", marks: [{ type: "link", attrs: { href: "https://example.org/" } }] },
          ],
        },
      ],
    }

    expect(collectComposerReferences(doc, "stream_target")).toEqual([
      { kind: "share", streamId: "stream_s", messageId: "msg_1" },
      { kind: "share", streamId: "stream_q", messageId: "msg_3" },
      { kind: "link", streamId: "stream_l", messageId: null },
      { kind: "link", streamId: "stream_m", messageId: "msg_4" },
      { kind: "link", streamId: "stream_c", messageId: null },
    ])
  })
})

describe("resolveSendWarning", () => {
  const refs: ComposerReference[] = [
    { kind: "share", streamId: "stream_s", messageId: "msg_1" },
    { kind: "link", streamId: "stream_l1", messageId: null },
    { kind: "link", streamId: "stream_l2", messageId: "msg_2" },
  ]

  it("reveal wins over unreachable", () => {
    expect(
      resolveSendWarning(
        refs,
        exposingAudiences([audience("stream_s", 1), audience("stream_l1", 5), audience("stream_l2", 2)])
      )
    ).toEqual({
      tone: "reveal",
      lead: audience("stream_s", 1),
      exposed: { reveal: ["stream_s"], unreachable: ["stream_l1", "stream_l2"] },
      convertibleStreamIds: ["stream_s"],
    })
  })

  it("unreachable leads with the max count; only exposed message links convert", () => {
    expect(resolveSendWarning(refs, exposingAudiences([audience("stream_l1", 5), audience("stream_l2", 2)]))).toEqual({
      tone: "unreachable",
      lead: audience("stream_l1", 5),
      exposed: { reveal: [], unreachable: ["stream_l1", "stream_l2"] },
      convertibleStreamIds: ["stream_l2"],
    })
    expect(resolveSendWarning(refs, exposingAudiences([audience("stream_l1", 5)]))).toEqual({
      tone: "unreachable",
      lead: audience("stream_l1", 5),
      exposed: { reveal: [], unreachable: ["stream_l1"] },
      convertibleStreamIds: [],
    })
  })
})
