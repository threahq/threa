import type { Pool } from "pg"
import { sql } from "@threahq/backend-common"
import { sealSlackToken } from "../../src/slack/tokens"
import { SYNTHETIC_SLACK, SYNTHETIC_TENANT_ID } from "../app"
import type { FakeSlack } from "./fake-slack"

const SYNTHETIC_TEAM_ID = SYNTHETIC_TENANT_ID
export const SYNTHETIC_TEAM_URL = "https://synthetic-team.slack.com/"

/** `users.info` bodies (/reference/objects/user-object), synthetic people only. */
export function syntheticUsers(): Map<string, Record<string, unknown>> {
  const person = (id: string, displayName: string, realName: string, updated: number, extra = {}) => ({
    id,
    team_id: SYNTHETIC_TEAM_ID,
    name: displayName.toLowerCase(),
    real_name: realName,
    deleted: false,
    is_bot: false,
    is_restricted: false,
    is_ultra_restricted: false,
    tz: "Europe/Stockholm",
    locale: "en-US",
    updated,
    profile: { display_name: displayName, real_name: realName },
    ...extra,
  })
  return new Map(
    [
      person("U0SYNTHA1", "Ada", "Ada Synthetic", 1764000001),
      person("U0SYNTHA2", "Bo", "Bo Synthetic", 1764000002),
      person("U0SYNTHA3", "Cy", "Cy Synthetic", 1764000003, { is_restricted: true }),
      person("U0SYNTHX1", "Xan", "Xan Elsewhere", 1764000004, { team_id: "T0OTHER00", tz: null }),
      person("U0SYNTHB1", "Buildbot", "Buildbot", 1764000005, { is_bot: true }),
    ].map((user) => [user.id, user])
  )
}

/** `conversations.info` bodies (/reference/objects/conversation-object). */
export function syntheticChannels(): Map<string, Record<string, unknown>> {
  return new Map(
    [
      { id: "C0SYNTH01", name: "general", is_channel: true, is_private: false, is_ext_shared: false },
      { id: "C0SYNTH02", name: "ops", is_channel: true, is_private: false, is_ext_shared: false },
      { id: "C0SYNTH03", name: "secret-plans", is_channel: true, is_private: true, is_ext_shared: false },
      { id: "C0SYNTH04", name: "partners", is_channel: true, is_private: false, is_ext_shared: true },
      { id: "G0SYNTH01", name: "old-planning", is_channel: false, is_group: true, is_private: true },
    ].map((channel) => [channel.id, channel])
  )
}

export function syntheticMembers(): Map<string, string[]> {
  return new Map([
    ["C0SYNTH03", ["U0SYNTHA1", "U0SYNTHA2", "U0SYNTHB1"]],
    ["G0SYNTH01", ["U0SYNTHA1", "U0SYNTHA2", "U0SYNTHA3"]],
  ])
}

export type SyntheticMessage = Record<string, unknown> & { ts: string }

export interface SyntheticWorkspace {
  users: Map<string, Record<string, unknown>>
  channels: Map<string, Record<string, unknown>>
  /** Members of the non-public conversations; every user is in every public one. */
  members: Map<string, string[]>
  /** Top-level messages per conversation, in any order. */
  history: Map<string, SyntheticMessage[]>
  /** Replies per `<channel>:<thread_ts>`, in any order; the parent comes from `history`. */
  replies: Map<string, SyntheticMessage[]>
  /** Messages per page of `conversations.history`, `conversations.replies` and `users.conversations`. */
  pageSize: number
  /** Tokens Slack answers `invalid_auth` for. */
  deadTokens: Set<string>
}

export function syntheticToken(slackUserId: string): string {
  return `xoxp-synthetic-${slackUserId.toLowerCase()}`
}

function tokenOwner(token: string | null): string | null {
  return token?.startsWith("xoxp-synthetic-") ? token.slice("xoxp-synthetic-".length).toUpperCase() : null
}

const tsValue = (ts: string) => Number(ts)

/** A cursor is the offset of the next item, as an opaque string; an empty `next_cursor` ends the walk. */
function paged<T>(items: T[], params: Record<string, string>, size: number): { items: T[]; next_cursor: string } {
  const offset = params.cursor ? Number(params.cursor) : 0
  const slice = items.slice(offset, offset + size)
  return { items: slice, next_cursor: offset + size < items.length ? String(offset + size) : "" }
}

/** A message as `conversations.history` returns it (/reference/objects/message-object). */
export function syntheticMessage(ts: string, user: string, text: string, extra: Record<string, unknown> = {}) {
  return { type: "message", ts, user, text, ...extra }
}

/** Slack's `ts` for `secondsAgo` seconds before now, with `micros` as its sub-second part. */
export function tsAgo(secondsAgo: number, micros = 0): string {
  return `${Math.floor(Date.now() / 1000) - secondsAgo}.${String(micros).padStart(6, "0")}`
}

/** Routes the Web API methods the worker calls to a mutable synthetic workspace. */
export function routeSyntheticWorkspace(fake: FakeSlack): SyntheticWorkspace {
  const workspace: SyntheticWorkspace = {
    users: syntheticUsers(),
    channels: syntheticChannels(),
    members: syntheticMembers(),
    history: new Map(),
    replies: new Map(),
    pageSize: 200,
    deadTokens: new Set(),
  }
  const answer = (token: string | null, body: () => unknown) =>
    token !== null && workspace.deadTokens.has(token) ? { ok: false, error: "invalid_auth" } : body()
  const isPublic = (channel: Record<string, unknown>) => channel.is_channel === true && channel.is_private !== true
  const canRead = (channelId: string, token: string | null) => {
    const channel = workspace.channels.get(channelId)
    if (!channel) return false
    return isPublic(channel) || (workspace.members.get(channelId) ?? []).includes(tokenOwner(token) ?? "")
  }
  const unreadable = (channelId: string) =>
    workspace.channels.has(channelId)
      ? { ok: false, error: "not_in_channel" }
      : { ok: false, error: "channel_not_found" }

  fake.route("auth.test", (_params, token) =>
    answer(token, () => ({ ok: true, url: SYNTHETIC_TEAM_URL, team_id: SYNTHETIC_TEAM_ID, user_id: "U0SYNTHA1" }))
  )
  fake.route("users.info", (params, token) =>
    answer(token, () => {
      const user = workspace.users.get(params.user ?? "")
      return user ? { ok: true, user } : { ok: false, error: "user_not_found" }
    })
  )
  // Slack answers a private channel's non-member as if the channel did not exist.
  fake.route("conversations.info", (params, token) =>
    answer(token, () => {
      const channelId = params.channel ?? ""
      if (!canRead(channelId, token)) return { ok: false, error: "channel_not_found" }
      return { ok: true, channel: workspace.channels.get(channelId) }
    })
  )
  fake.route("conversations.members", (params, token) =>
    answer(token, () => {
      const channelId = params.channel ?? ""
      if (!canRead(channelId, token)) return { ok: false, error: "channel_not_found" }
      const members = workspace.members.get(channelId)
      return members
        ? { ok: true, members, response_metadata: { next_cursor: "" } }
        : { ok: false, error: "channel_not_found" }
    })
  )
  fake.route("users.list", (params, token) =>
    answer(token, () => {
      const page = paged([...workspace.users.values()], params, workspace.pageSize)
      return { ok: true, members: page.items, response_metadata: { next_cursor: page.next_cursor } }
    })
  )
  // The installed tokens hold no im or mpim scope, so Slack refuses a listing that asks for those types.
  fake.route("users.conversations", (params, token) =>
    answer(token, () => {
      const types = (params.types ?? "").split(",")
      if (types.includes("im") || types.includes("mpim")) return { ok: false, error: "missing_scope" }
      const owner = tokenOwner(token) ?? ""
      const joined = [...workspace.channels.values()].filter(
        (channel) => isPublic(channel) || (workspace.members.get(channel.id as string) ?? []).includes(owner)
      )
      const page = paged(joined, params, workspace.pageSize)
      return { ok: true, channels: page.items, response_metadata: { next_cursor: page.next_cursor } }
    })
  )
  // /reference/methods/conversations.history: newest first; `oldest` and `latest` exclusive.
  fake.route("conversations.history", (params, token) =>
    answer(token, () => {
      const channelId = params.channel ?? ""
      if (!canRead(channelId, token)) return unreadable(channelId)
      const oldest = params.oldest ? tsValue(params.oldest) : -Infinity
      const latest = params.latest ? tsValue(params.latest) : Infinity
      const messages = (workspace.history.get(channelId) ?? [])
        .filter((message) => tsValue(message.ts) > oldest && tsValue(message.ts) < latest)
        .sort((a, b) => tsValue(b.ts) - tsValue(a.ts))
      const page = paged(messages, params, workspace.pageSize)
      return {
        ok: true,
        messages: page.items,
        has_more: page.next_cursor !== "",
        response_metadata: { next_cursor: page.next_cursor },
      }
    })
  )
  // /reference/methods/conversations.replies: the parent, then replies after `oldest`, oldest first.
  fake.route("conversations.replies", (params, token) =>
    answer(token, () => {
      const channelId = params.channel ?? ""
      if (!canRead(channelId, token)) return unreadable(channelId)
      const parent = (workspace.history.get(channelId) ?? []).find((message) => message.ts === params.ts)
      if (!parent) return { ok: false, error: "thread_not_found" }
      const oldest = params.oldest ? tsValue(params.oldest) : -Infinity
      const replies = (workspace.replies.get(`${channelId}:${params.ts}`) ?? [])
        .filter((message) => tsValue(message.ts) > oldest)
        .sort((a, b) => tsValue(a.ts) - tsValue(b.ts))
      const page = paged(replies, params, workspace.pageSize)
      return {
        ok: true,
        messages: params.cursor ? page.items : [parent, ...page.items],
        has_more: page.next_cursor !== "",
        response_metadata: { next_cursor: page.next_cursor },
      }
    })
  )
  return workspace
}

/** Stores sealed user tokens as the OAuth install would, oldest first in the given order. */
export async function installSyntheticTokens(pool: Pool, slackUserIds: string[]): Promise<void> {
  for (const [order, slackUserId] of slackUserIds.entries()) {
    const sealed = sealSlackToken({
      tokenSecret: SYNTHETIC_SLACK.tokenSecret,
      tenantId: SYNTHETIC_TEAM_ID,
      slackUserId,
      token: syntheticToken(slackUserId),
    })
    await pool.query(sql`
      INSERT INTO slack_user_tokens (tenant_id, slack_user_id, team_id, token_sealed, scopes, installed_at)
      VALUES (
        ${SYNTHETIC_TEAM_ID}, ${slackUserId}, ${SYNTHETIC_TEAM_ID}, ${JSON.stringify(sealed)}, 'channels:history',
        NOW() - make_interval(secs => ${slackUserIds.length - order})
      )
    `)
  }
}
