import { describe, expect, test } from "bun:test"
import { ChannelAllowlist } from "./allowlist"
import type { SlackMessage } from "./types"

describe("ChannelAllowlist under a list", () => {
  const allowlist = new ChannelAllowlist(new Set(["C0SYNTH01"]))

  test("should drop unlisted and sourceless quotes and refuse an event with unparseable conversation fields when an allowlist is set", () => {
    const message = {
      ts: "1765000000.000100",
      attachments: [
        { channel_id: "C0SYNTH01", is_share: true, text: "listed quote" },
        { channel_id: "C0SYNTH02", is_share: true, text: "unlisted quote" },
        { is_share: true, text: "sourceless quote" },
        { channel_id: 42, text: "unparseable quote" },
        { title: "link preview" },
      ],
    } as unknown as SlackMessage

    expect({
      attachments: allowlist.withoutUnlistedQuotes(message).attachments,
      unparseableEvent: allowlist.allowsEvent({ type: "message", channel: 42 }),
      listedEvent: allowlist.allowsEvent({ type: "message", channel: "C0SYNTH01" }),
    }).toEqual({
      attachments: [{ channel_id: "C0SYNTH01", is_share: true, text: "listed quote" }, { title: "link preview" }],
      unparseableEvent: false,
      listedEvent: true,
    })
  })
})
