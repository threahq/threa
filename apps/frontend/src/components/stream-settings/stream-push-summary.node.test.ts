import { describe, expect, it } from "vitest"
import { StreamTypes } from "@threahq/types"
import { SETTING_CHOICE_LABELS } from "@/components/settings/settings-registry"
import { summarizeStreamPush, type StreamPushInput } from "./stream-push-summary"

const PUSH = SETTING_CHOICE_LABELS["notification-level"]

const base: StreamPushInput = {
  streamType: StreamTypes.CHANNEL,
  level: null,
  inherited: { level: "mentions", from: null },
  account: "all",
  quietOutsideWorkingHours: false,
  pauseLabel: null,
  device: "on",
}

function explain(input: Partial<StreamPushInput>, noun = "channel") {
  const { result, reasons } = summarizeStreamPush({ ...base, ...input }, noun)
  return {
    result,
    reasons: reasons.map((reason) =>
      reason
        .map((part) => {
          if (typeof part === "string") return part
          return `[${part.text}→${"setting" in part ? part.setting : part.streamId}]`
        })
        .join("")
    ),
  }
}

describe("summarizeStreamPush", () => {
  it("leads with what pushes, then the stream's level and the account level, including a stream on its type's default", () => {
    expect(explain({})).toEqual({
      result: "You'll get pushes for @mentions.",
      reasons: [
        "This channel follows the channel default, Mentions only.",
        `Your [push setting→notification-level] is ${PUSH.all}.`,
      ],
    })
    expect(explain({ streamType: StreamTypes.THREAD, inherited: { level: "activity", from: null } }, "thread")).toEqual(
      {
        result: "You'll get pushes for @mentions, reactions and thread replies.",
        reasons: [
          "This thread follows the thread default, Activity.",
          `Your [push setting→notification-level] is ${PUSH.all}.`,
        ],
      }
    )
  })

  it("names the parent a stream with no level of its own follows, and links to its level", () => {
    const thread = (level: "muted" | "activity") =>
      explain(
        {
          streamType: StreamTypes.THREAD,
          inherited: { level, from: { name: "#general", streamId: "stream_general" } },
        },
        "thread"
      )
    expect({ muted: thread("muted"), activity: thread("activity") }).toEqual({
      muted: {
        result: "You won't get pushes from this thread.",
        reasons: ["This thread takes Muted from [#general→stream_general]."],
      },
      activity: {
        result: "You'll get pushes for @mentions, reactions and thread replies.",
        reasons: [
          "This thread takes Activity from [#general→stream_general].",
          `Your [push setting→notification-level] is ${PUSH.all}.`,
        ],
      },
    })
  })

  it("lets the stream's own level win over the one it would inherit", () => {
    expect(
      explain(
        {
          streamType: StreamTypes.THREAD,
          level: "everything",
          inherited: { level: "muted", from: { name: "#general", streamId: "stream_general" } },
        },
        "thread"
      ).reasons[0]
    ).toBe("This thread is set to Everything.")
  })

  it("keeps DMs and scratchpads whole under mentions-only, as the push gate does", () => {
    expect(
      explain({ streamType: StreamTypes.DM, inherited: { level: "everything", from: null }, account: "mentions" }, "DM")
    ).toEqual({
      result: "You'll get pushes for every message.",
      reasons: [
        "This DM follows the DM default, Everything.",
        `Your [push setting→notification-level] is ${PUSH.mentions}, which still covers DMs.`,
      ],
    })
  })

  it("says nothing pushes from a muted stream, without blaming the account or anything else", () => {
    expect(explain({ level: "muted", account: "none", pauseLabel: "Notifications paused", device: "blocked" })).toEqual(
      {
        result: "You won't get pushes from this channel.",
        reasons: ["This channel is set to Muted."],
      }
    )
  })

  it("qualifies the result with an active pause, quiet hours and this device, and links each reason", () => {
    expect(
      explain({
        level: "everything",
        pauseLabel: "Notifications paused until 14:30",
        quietOutsideWorkingHours: true,
        device: "blocked",
      })
    ).toEqual({
      result:
        "You'll get pushes for every message, once your pause ends, during working hours, but not on this device.",
      reasons: [
        "This channel is set to Everything.",
        `Your [push setting→notification-level] is ${PUSH.all}.`,
        "[Notifications paused until 14:30→pause].",
        "None arrive outside your [working hours→quiet-hours].",
        "Your browser blocks them on [this device→push-device].",
      ],
    })
  })
})
