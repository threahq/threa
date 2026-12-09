import {
  type JSONContent,
  type MentionActorType,
  MENTION_BROADCAST_HERE,
  MENTION_BROADCAST_CHANNEL,
} from "@threahq/types"
import {
  collectUnresolvedChannelLinkSlugs,
  collectUnresolvedMentionSlugs,
  mapMentionAndChannelNodes,
  unresolvedTriggersToText,
} from "@threahq/prosemirror"
import type { Querier } from "../../db"
import { PeoplePurposes, UserRepository, type PeopleViewer } from "../workspaces"
import { PersonaRepository } from "../agents"
import { BotRepository } from "../public-api"
import { StreamRepository } from "../streams"

export interface MentionResolutionMaps {
  mentionSlugToActor: Map<string, { id: string; actorType: MentionActorType }>
  channelSlugToStreamId: Map<string, string>
}

export function applyMentionResolution(
  contentJson: JSONContent,
  maps: MentionResolutionMaps
): { contentJson: JSONContent; changed: boolean } {
  let changed = false

  const next = mapMentionAndChannelNodes(contentJson, (node) => {
    const attrs = node.attrs
    if (!attrs) return undefined
    const id = attrs.id
    const slug = attrs.slug
    if (typeof id !== "string" || typeof slug !== "string") return undefined
    const lower = slug.toLowerCase()

    if (node.type === "mention") {
      if (lower === "here") {
        if (id === MENTION_BROADCAST_HERE && attrs.mentionType === "broadcast") return undefined
        changed = true
        return { ...attrs, id: MENTION_BROADCAST_HERE, mentionType: "broadcast" }
      }
      if (lower === "channel") {
        if (id === MENTION_BROADCAST_CHANNEL && attrs.mentionType === "broadcast") return undefined
        changed = true
        return { ...attrs, id: MENTION_BROADCAST_CHANNEL, mentionType: "broadcast" }
      }
      const actor = maps.mentionSlugToActor.get(lower)
      if (!actor) return undefined
      if (id === actor.id && attrs.mentionType === actor.actorType) return undefined
      changed = true
      return { ...attrs, id: actor.id, mentionType: actor.actorType }
    }

    const streamId = maps.channelSlugToStreamId.get(lower)
    if (!streamId || id === streamId) return undefined
    changed = true
    return { ...attrs, id: streamId }
  })

  return { contentJson: changed ? next : contentJson, changed }
}

export async function buildMentionResolutionMaps(
  querier: Querier,
  workspaceId: string,
  input: { mentionSlugs: string[]; channelSlugs: string[] },
  viewer: PeopleViewer
): Promise<MentionResolutionMaps> {
  const mentionSlugToActor = new Map<string, { id: string; actorType: MentionActorType }>()
  const channelSlugToStreamId = new Map<string, string>()

  const pending = new Set(input.mentionSlugs.map((slug) => slug.toLowerCase()))

  if (pending.size > 0) {
    const users = await UserRepository.findBySlugs(querier, workspaceId, [...pending], {
      viewer,
      purpose: PeoplePurposes.TARGETABLE,
    })
    for (const user of users) {
      const key = user.slug.toLowerCase()
      if (pending.has(key)) {
        mentionSlugToActor.set(key, { id: user.id, actorType: "user" })
        pending.delete(key)
      }
    }
  }

  if (pending.size > 0) {
    const personas = await PersonaRepository.findBySlugs(
      querier,
      [...pending],
      workspaceId,
      viewer.kind === "user" ? viewer.userId : undefined
    )
    for (const persona of personas) {
      const key = persona.slug.toLowerCase()
      if (pending.has(key)) {
        mentionSlugToActor.set(key, { id: persona.id, actorType: "persona" })
        pending.delete(key)
      }
    }
  }

  if (pending.size > 0) {
    const bots = await BotRepository.findBySlugs(querier, workspaceId, [...pending])
    for (const bot of bots) {
      if (!bot.slug) continue
      const key = bot.slug.toLowerCase()
      if (pending.has(key)) {
        mentionSlugToActor.set(key, { id: bot.id, actorType: "bot" })
        pending.delete(key)
      }
    }
  }

  if (input.channelSlugs.length > 0) {
    const streams = await StreamRepository.findBySlugs(querier, workspaceId, input.channelSlugs)
    for (const stream of streams) {
      if (stream.slug) {
        channelSlugToStreamId.set(stream.slug.toLowerCase(), stream.id)
      }
    }
  }

  return { mentionSlugToActor, channelSlugToStreamId }
}

export async function resolveMentionContent(
  querier: Querier,
  workspaceId: string,
  contentJson: JSONContent,
  viewer: PeopleViewer
): Promise<{ contentJson: JSONContent; changed: boolean }> {
  const mentionSlugs = collectUnresolvedMentionSlugs(contentJson)
  const channelSlugs = collectUnresolvedChannelLinkSlugs(contentJson)
  if (mentionSlugs.length === 0 && channelSlugs.length === 0 && !hasUnnormalizedBroadcast(contentJson)) {
    return { contentJson, changed: false }
  }

  const maps = await buildMentionResolutionMaps(querier, workspaceId, { mentionSlugs, channelSlugs }, viewer)
  const resolved = applyMentionResolution(contentJson, maps)
  const demoted = unresolvedTriggersToText(resolved.contentJson)
  return { contentJson: demoted.contentJson, changed: resolved.changed || demoted.changed }
}

function hasUnnormalizedBroadcast(contentJson: JSONContent): boolean {
  let found = false
  const walk = (node: JSONContent): void => {
    if (found) return
    if (node.type === "mention") {
      const slug = node.attrs?.slug
      const id = node.attrs?.id
      if (typeof slug === "string") {
        const lower = slug.toLowerCase()
        if (
          (lower === "here" && id !== MENTION_BROADCAST_HERE) ||
          (lower === "channel" && id !== MENTION_BROADCAST_CHANNEL)
        ) {
          found = true
          return
        }
      }
    }
    if (node.content) {
      for (const child of node.content) walk(child)
    }
  }
  walk(contentJson)
  return found
}
