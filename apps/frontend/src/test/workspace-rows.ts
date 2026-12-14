import { BotTraits, type WorkspacePermissionSlug } from "@threahq/types"
import { db, type CachedBot, type CachedStream, type CachedStreamMembership, type CachedWorkspaceUser } from "@/db"

export type { CachedBot, CachedPersona } from "@/db"

export function makeAgentBot(workspaceId: string, id: string, overrides: Partial<CachedBot> = {}): CachedBot {
  return {
    id,
    workspaceId,
    type: "personal",
    ownerUserId: "member_1",
    traits: [BotTraits.ACTIVE_SCRATCHPAD],
    slug: id,
    name: id,
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    archivedAt: null,
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
    ...overrides,
  }
}

export function workspaceUsersTable(): typeof db.workspaceUsers {
  return db.workspaceUsers
}

export function botsTable(): typeof db.bots {
  return db.bots
}

export function personasTable(): typeof db.personas {
  return db.personas
}

export function workspaceMetadataTable(): typeof db.workspaceMetadata {
  return db.workspaceMetadata
}

export async function storeViewerPermissions(
  workspaceId: string,
  viewerPermissions: WorkspacePermissionSlug[]
): Promise<void> {
  const existing = await db.workspaceMetadata.get(workspaceId)
  await db.workspaceMetadata.put({
    id: workspaceId,
    workspaceId,
    emojis: [],
    emojiWeights: {},
    commands: [],
    _cachedAt: 1,
    ...existing,
    viewerPermissions,
  })
}

export function draftScratchpadsTable(): typeof db.draftScratchpads {
  return db.draftScratchpads
}

export async function clearWorkspaceActorTables(): Promise<void> {
  await db.workspaceUsers.clear()
  await db.personas.clear()
  await db.bots.clear()
  await db.workspaceMetadata.clear()
}

export async function seedWorkspaceUser(workspaceId: string, id: string, name = "Test User"): Promise<void> {
  const user: CachedWorkspaceUser = {
    id,
    workspaceId,
    workosUserId: `workos_${id}`,
    email: `${id}@example.com`,
    role: "member",
    slug: id,
    name,
    description: null,
    avatarUrl: null,
    timezone: null,
    locale: null,
    pronouns: null,
    phone: null,
    githubUsername: null,
    statusEmoji: null,
    statusText: null,
    statusExpiresAt: null,
    statusPausesNotifications: false,
    notificationsPausedUntil: null,
    notificationsPausedIndefinitely: false,
    setupCompleted: true,
    joinedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
  }
  await db.workspaceUsers.put(user)
}

export async function clearStreamConnections(): Promise<void> {
  await db.streamConnections.clear()
}

export function streamsTable(): typeof db.streams {
  return db.streams
}

export async function clearStreams(): Promise<void> {
  await db.streams.clear()
}

export function eventsTable(): typeof db.events {
  return db.events
}

export function pendingOperationsTable(): typeof db.pendingOperations {
  return db.pendingOperations
}

export function makeCachedStream(workspaceId: string, id: string, overrides: Partial<CachedStream> = {}): CachedStream {
  return {
    id,
    workspaceId,
    type: "channel",
    displayName: id,
    slug: id,
    description: null,
    visibility: "public",
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "usr_1",
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    archivedAt: null,
    _cachedAt: 1,
    ...overrides,
  }
}

export async function seedStream(
  workspaceId: string,
  id: string,
  overrides: Partial<CachedStream> = {}
): Promise<void> {
  await db.streams.put(makeCachedStream(workspaceId, id, overrides))
}

export async function seedStreamMembership(
  workspaceId: string,
  streamId: string,
  overrides: Partial<CachedStreamMembership> = {}
): Promise<void> {
  await db.streamMemberships.put({
    id: `${workspaceId}:${streamId}`,
    workspaceId,
    streamId,
    memberId: "member_1",
    notificationLevel: null,
    joinedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
    ...overrides,
  })
}

export async function clearStreamMemberships(): Promise<void> {
  await db.streamMemberships.clear()
}

export function withoutWorkspace<T extends { workspaceId: string }>(row: T): Omit<T, "workspaceId"> {
  const { workspaceId: _omitted, ...rest } = row
  return rest
}
