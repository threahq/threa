import type { CommandArgumentInfo, CommandKind, CommandScope } from "@threahq/types"

export interface Mentionable {
  id: string
  slug: string
  name: string
  type: "user" | "persona" | "bot" | "broadcast"
  avatarEmoji?: string
  avatarUrl?: string
  isCurrentUser?: boolean
  isPersonal?: boolean
  mentionOnly?: boolean
  formerMember?: boolean
}

export interface ChannelItem {
  id: string
  slug: string
  name: string
  type: "channel" | "scratchpad"
  memberCount?: number
}

export type CommandPlacement = "inline" | "message"

export interface CommandItem {
  name: string
  description: string
  category?: string
  kind?: CommandKind
  scope?: CommandScope
  args?: CommandArgumentInfo[]
  clientActionId?: string
  placement?: CommandPlacement
}
