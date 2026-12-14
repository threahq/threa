import { useCallback, useMemo } from "react"
import type { Mentionable } from "@/components/editor/triggers/types"
import {
  isPickableUser,
  useWorkspaceUsers,
  useWorkspacePersonas,
  useWorkspaceBots,
  useWorkspaceStreamsSelect,
  type CachedStream,
  useWorkspaceStreamsRaw,
} from "@/stores/workspace-store"
import { useParams } from "react-router-dom"
import { useUser } from "@/auth"
import { rankMatches } from "@/lib/match-score"
import { useStreamBootstrap } from "./use-streams"
import { streamHydrationFallback, type CacheReadableStreamBootstrap } from "@/sync/bootstrap-contract"
import { useWorkspaceEmoji } from "./use-workspace-emoji"
import { getPersonaAvatarUrl, StreamTypes, type StreamType } from "@threahq/types"
import type { MentionTypeLookup } from "@threahq/prosemirror"

export interface MentionStreamContext {
  streamType: StreamType
  rootStreamType?: StreamType
  inviteMode?: boolean
  memberIds?: Set<string>
  botMemberIds?: Set<string>
  connectedWorkspaceIds?: ReadonlySet<string>
  sharedCopy?: boolean
  canInviteBots?: boolean
}

interface MentionStreamSource {
  id: string
  type: StreamType
  rootStreamId?: string | null
  originWorkspaceId?: string | null
}

const selectMentionAccess = streamHydrationFallback(["connectedWorkspaces"], pickMentionAccess)

function pickMentionAccess(bootstrap: CacheReadableStreamBootstrap<"connectedWorkspaces">) {
  return {
    members: bootstrap.members,
    botMemberIds: bootstrap.botMemberIds,
    connectedWorkspaces: bootstrap.connectedWorkspaces,
  }
}

export function useMentionStreamContext(
  workspaceId: string,
  stream: MentionStreamSource | null | undefined
): MentionStreamContext | undefined {
  const rootStreamId = stream?.rootStreamId ?? null
  const streamId = stream?.id ?? ""

  const { data: currentBootstrap } = useStreamBootstrap(workspaceId, streamId, {
    enabled: !!streamId && !rootStreamId,
    select: selectMentionAccess,
  })
  const { data: rootBootstrap } = useStreamBootstrap(workspaceId, rootStreamId ?? "", {
    enabled: !!rootStreamId,
    select: selectMentionAccess,
  })
  const accessBootstrap = rootStreamId ? rootBootstrap : currentBootstrap

  const currentUser = useUser()
  const workspaceUsers = useWorkspaceUsers(workspaceId)
  const currentUserRole = useMemo(
    () => workspaceUsers.find((u) => u.workosUserId === currentUser?.id)?.role,
    [workspaceUsers, currentUser?.id]
  )

  const streamType = stream?.type
  const sharedCopy = !!stream?.originWorkspaceId
  const selectRootType = useCallback(
    (streams: CachedStream[]) =>
      streamType === StreamTypes.THREAD && rootStreamId ? streams.find((s) => s.id === rootStreamId)?.type : undefined,
    [streamType, rootStreamId]
  )
  const rootStreamType = useWorkspaceStreamsSelect(workspaceId, selectRootType)
  const members = accessBootstrap?.members
  const botMemberIds = accessBootstrap?.botMemberIds
  const accessLoaded = !!accessBootstrap
  const connectedWorkspaces = accessBootstrap?.connectedWorkspaces

  return useMemo<MentionStreamContext | undefined>(() => {
    if (!streamType) return undefined
    const ctx: MentionStreamContext = { streamType }
    if (rootStreamType) ctx.rootStreamType = rootStreamType
    if (sharedCopy) ctx.sharedCopy = true
    if (members) {
      const ids = new Set(members.map((m) => m.memberId))
      for (const botId of botMemberIds ?? []) ids.add(botId)
      ctx.memberIds = ids
    }
    if (botMemberIds) ctx.botMemberIds = new Set(botMemberIds)
    if (accessLoaded) ctx.connectedWorkspaceIds = new Set(connectedWorkspaces?.map((workspace) => workspace.id))
    ctx.canInviteBots = currentUserRole === "admin" || currentUserRole === "owner"
    return ctx
  }, [
    streamType,
    rootStreamType,
    sharedCopy,
    members,
    botMemberIds,
    accessLoaded,
    connectedWorkspaces,
    currentUserRole,
  ])
}

const BROADCAST_CHANNEL: Mentionable = {
  id: "broadcast:channel",
  slug: "channel",
  name: "Channel",
  type: "broadcast",
  avatarEmoji: "📢",
}

const BROADCAST_HERE: Mentionable = {
  id: "broadcast:here",
  slug: "here",
  name: "Here",
  type: "broadcast",
  avatarEmoji: "👋",
}

const ALL_BROADCAST_MENTIONS: Mentionable[] = [BROADCAST_CHANNEL, BROADCAST_HERE]

export function filterBroadcastMentions(ctx?: MentionStreamContext): Mentionable[] {
  if (!ctx) return ALL_BROADCAST_MENTIONS

  const effectiveType = ctx.rootStreamType ?? ctx.streamType

  const allowed: Mentionable[] = []

  if (effectiveType === StreamTypes.CHANNEL) {
    allowed.push(BROADCAST_CHANNEL)
  }

  if (effectiveType === StreamTypes.CHANNEL || effectiveType === StreamTypes.DM) {
    allowed.push(BROADCAST_HERE)
  }

  return allowed
}

export function useMentionables(streamContext?: MentionStreamContext, { includeHostCopies = false } = {}) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const workspaceUsers = useWorkspaceUsers(workspaceId ?? "")
  const workspacePersonas = useWorkspacePersonas(workspaceId ?? "")
  const workspaceBots = useWorkspaceBots(workspaceId ?? "")
  const currentUser = useUser()
  const { toEmoji } = useWorkspaceEmoji(workspaceId ?? "")

  const mentionables = useMemo<Mentionable[]>(() => {
    const broadcasts = filterBroadcastMentions(streamContext)

    const currentUserId = currentUser?.id
    const connectedWorkspaceIds = streamContext?.inviteMode ? undefined : streamContext?.connectedWorkspaceIds
    const listedUsers = includeHostCopies
      ? workspaceUsers
      : workspaceUsers.filter((u) => !u.originWorkspaceId || connectedWorkspaceIds?.has(u.originWorkspaceId))
    const users: Mentionable[] = listedUsers.map((u) => ({
      id: u.id,
      slug: u.slug,
      name: u.name,
      type: "user",
      isCurrentUser: u.workosUserId === currentUserId,
      ...(!u.originWorkspaceId && !isPickableUser(u) && { formerMember: true }),
    }))

    users.sort((a, b) => {
      if (a.isCurrentUser) return -1
      if (b.isCurrentUser) return 1
      return 0
    })

    const personas: Mentionable[] = (streamContext?.sharedCopy ? [] : workspacePersonas).map((persona) => {
      const emoji = persona.avatarEmoji ? toEmoji(persona.avatarEmoji) : undefined
      return {
        id: persona.id,
        slug: persona.slug,
        name: persona.name,
        type: "persona",
        avatarEmoji: emoji ?? undefined,
        avatarUrl: getPersonaAvatarUrl(workspaceId ?? "", persona.avatarUrl, 64),
        isPersonal: persona.managedBy === "user",
      }
    })

    const viewerWorkspaceUserId = workspaceUsers.find((u) => u.workosUserId === currentUserId)?.id

    const bots: Mentionable[] = workspaceBots
      .filter((b) => b.slug !== null && b.archivedAt === null)
      .map((bot) => ({
        id: bot.id,
        slug: bot.slug!,
        name: bot.name,
        type: "bot",
        avatarEmoji: bot.avatarEmoji ?? undefined,
        avatarUrl: bot.avatarUrl ?? undefined,
        mentionOnly: bot.type === "personal" && bot.ownerUserId !== viewerWorkspaceUserId,
      }))

    if (streamContext?.inviteMode && streamContext.memberIds) {
      const memberIds = streamContext.memberIds
      const inviteables = [...users]
      if (streamContext.canInviteBots) {
        inviteables.push(...bots)
      }
      return inviteables.filter((m) => !memberIds.has(m.id))
    }

    const memberBots = streamContext?.botMemberIds ? bots.filter((b) => streamContext.botMemberIds!.has(b.id)) : bots

    return [...users, ...personas, ...memberBots, ...broadcasts]
  }, [
    workspaceUsers,
    workspacePersonas,
    workspaceBots,
    currentUser?.id,
    toEmoji,
    streamContext,
    workspaceId,
    includeHostCopies,
  ])

  return {
    mentionables,
    isLoading: false,
  }
}

export function useMarkdownTriggerLookups(mentionables: Mentionable[]): {
  getMentionType: MentionTypeLookup
  isKnownChannel: (slug: string) => boolean
} {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const streams = useWorkspaceStreamsRaw(workspaceId)

  const getMentionType = useMemo<MentionTypeLookup>(() => {
    const slugToType = new Map<string, "user" | "persona" | "bot" | "broadcast" | "me">()
    for (const m of mentionables) {
      slugToType.set(m.slug, m.isCurrentUser ? "me" : m.type)
    }
    return (slug) => slugToType.get(slug) ?? null
  }, [mentionables])

  const isKnownChannel = useMemo(() => {
    const slugs = new Set(streams.flatMap((stream) => (stream.slug ? [stream.slug] : [])))
    return (slug: string) => slugs.has(slug)
  }, [streams])

  return { getMentionType, isKnownChannel }
}

export function filterMentionables(items: Mentionable[], query: string): Mentionable[] {
  if (!query) return items

  if (query.toLowerCase() === "me") {
    const currentUser = items.find((item) => item.isCurrentUser)
    if (currentUser) return [currentUser]
  }

  return rankMatches(items, query, (item) => ({ labels: [item.slug, item.name] }))
}

export function filterSearchMentionables(items: Mentionable[], query: string): Mentionable[] {
  const searchableItems = items.filter((item) => item.type !== "broadcast")
  return filterMentionables(searchableItems, query)
}

export function filterUsersOnly(items: Mentionable[], query: string): Mentionable[] {
  const usersOnly = items.filter((item) => item.type === "user")
  return filterMentionables(usersOnly, query)
}
