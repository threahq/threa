import { StreamTypes, type NotificationLevel, type PrefNotificationLevel, type StreamType } from "@threahq/types"
import { SETTING_CHOICE_LABELS, type SettingId } from "@/components/settings/settings-registry"
import type { PushDeviceState } from "@/hooks/push-device-state"

export interface StreamPushInput {
  streamType: StreamType
  level: NotificationLevel | null
  inherited: { level: NotificationLevel; from: { name: string; streamId: string } | null }
  account: PrefNotificationLevel
  quietOutsideWorkingHours: boolean
  pauseLabel: string | null
  device: PushDeviceState | null
}

export type StreamPushPart = string | { text: string; setting: SettingId } | { text: string; streamId: string }

export interface StreamPushSummary {
  result: string
  reasons: StreamPushPart[][]
}

export const STREAM_LETS_THROUGH: Record<Exclude<NotificationLevel, "muted">, string> = {
  everything: "every message",
  activity: "@mentions, reactions and thread replies",
  mentions: "@mentions",
}

const DEVICE_BLOCKS: Partial<Record<PushDeviceState, StreamPushPart[]>> = {
  blocked: ["Your browser blocks them on ", { text: "this device", setting: "push-device" }, "."],
  off: [{ text: "Push is off on this device", setting: "push-device" }, "."],
  unsupported: [{ text: "This browser", setting: "push-device" }, " can't receive them."],
  error: [{ text: "Push on this device", setting: "push-device" }, " couldn't turn on."],
}

export function summarizeStreamPush(input: StreamPushInput, noun: string): StreamPushSummary {
  const labels = SETTING_CHOICE_LABELS["stream-notifications"]
  const { inherited } = input
  const level = input.level ?? inherited.level
  let streamReason: StreamPushPart[] = [`This ${noun} follows the ${noun} default, ${labels[inherited.level]}.`]
  if (input.level !== null) streamReason = [`This ${noun} is set to ${labels[input.level]}.`]
  else if (inherited.from) {
    streamReason = [
      `This ${noun} takes ${labels[inherited.level]} from `,
      { text: inherited.from.name, streamId: inherited.from.streamId },
      ".",
    ]
  }
  const none = `You won't get pushes from this ${noun}.`
  if (level === "muted") return { result: none, reasons: [streamReason] }

  const pushSetting = { text: "push setting", setting: "notification-level" } as const
  const account = SETTING_CHOICE_LABELS["notification-level"][input.account]
  if (input.account === "none") {
    return { result: none, reasons: [streamReason, ["Your ", pushSetting, ` is ${account}.`]] }
  }

  const direct = input.streamType === StreamTypes.DM || input.streamType === StreamTypes.SCRATCHPAD
  const filtersMentions = input.account === "mentions" && level !== "mentions"
  const narrowed = filtersMentions && !direct
  let accountTail = "."
  if (narrowed) accountTail = ", which narrows it to @mentions."
  else if (filtersMentions) accountTail = `, which still covers ${noun}s.`
  const reasons: StreamPushPart[][] = [streamReason, ["Your ", pushSetting, ` is ${account}${accountTail}`]]

  const holds: string[] = []
  if (input.pauseLabel) {
    holds.push("once your pause ends")
    reasons.push([{ text: input.pauseLabel, setting: "pause" }, "."])
  }
  if (input.quietOutsideWorkingHours) {
    holds.push("during working hours")
    reasons.push(["None arrive outside your ", { text: "working hours", setting: "quiet-hours" }, "."])
  }
  if (input.device === "server-off") {
    return {
      result: `You won't get pushes from this ${noun}. Push isn't set up on this Threa server.`,
      reasons: [...reasons, [{ text: "Push isn't set up on this Threa server", setting: "push-device" }, "."]],
    }
  }
  const device = input.device && DEVICE_BLOCKS[input.device]
  if (device) {
    holds.push("but not on this device")
    reasons.push(device)
  }

  const what = narrowed ? "@mentions only" : STREAM_LETS_THROUGH[level]
  return { result: [`You'll get pushes for ${what}`, ...holds].join(", ") + ".", reasons }
}
