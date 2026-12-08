import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import {
  db,
  type CachedActorCopy,
  type CachedBot,
  type CachedPersona,
  type CachedWorkspaceMetadata,
  type CachedWorkspaceUser,
} from "@/db"
import { useActors } from "@/hooks/use-actors"
import { resetWorkspaceStoreCache, upsertWorkspacePersonaCache } from "./workspace-store"
import { resetActorLookups } from "./actor-lookup"
import { resetWorkspaceTableRegistry } from "./workspace-table-registry"

const WORKSPACE = "ws_1"

function makeUser(id: string, name: string): CachedWorkspaceUser {
  return {
    id,
    workspaceId: WORKSPACE,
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
}

function makePersona(id: string, name: string): CachedPersona {
  return {
    id,
    workspaceId: WORKSPACE,
    slug: name.toLowerCase(),
    name,
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    systemPrompt: null,
    model: "claude-sonnet-4-20250514",
    temperature: null,
    maxTokens: null,
    enabledTools: null,
    managedBy: "system",
    ownerUserId: null,
    status: "active",
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
  }
}

function makeBot(id: string, name: string): CachedBot {
  return {
    id,
    workspaceId: WORKSPACE,
    type: "shared",
    ownerUserId: null,
    traits: [],
    slug: name.toLowerCase(),
    name,
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    archivedAt: null,
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
  }
}

function makeCopy(id: string, name: string, avatarEmoji: string | null = null): CachedActorCopy {
  return { id, workspaceId: WORKSPACE, originWorkspaceId: "ws_host", name, avatarEmoji, _cachedAt: 1 }
}

function makeMetadata(): CachedWorkspaceMetadata {
  return {
    id: WORKSPACE,
    workspaceId: WORKSPACE,
    emojis: [
      { shortcode: "smile", emoji: "😄", type: "unicode", group: "people", order: 1, aliases: ["grin"] },
      { shortcode: "thread", emoji: "🧵", type: "unicode", group: "objects", order: 2, aliases: [] },
    ],
    emojiWeights: {},
    _cachedAt: 1,
  } as CachedWorkspaceMetadata
}

describe("actor lookup", () => {
  beforeEach(async () => {
    resetWorkspaceTableRegistry()
    resetWorkspaceStoreCache()
    resetActorLookups()
    await db.workspaceUsers.clear()
    await db.personas.clear()
    await db.bots.clear()
    await db.actorCopies.clear()
    await db.workspaceMetadata.clear()
    await db.streams.clear()
  })

  afterEach(() => {
    resetWorkspaceTableRegistry()
    resetActorLookups()
    vi.restoreAllMocks()
  })

  it("the identity changes when a user's name changes, and the new name resolves", async () => {
    await db.workspaceUsers.put(makeUser("usr_1", "Ada"))
    await db.workspaceMetadata.put(makeMetadata())
    const { result } = renderHook(() => useActors(WORKSPACE))
    await waitFor(() => expect(result.current.getActorName("usr_1", "user")).toBe("Ada"))
    const before = result.current

    await act(async () => {
      await db.workspaceUsers.put(makeUser("usr_1", "Ada Lovelace"))
    })
    await waitFor(() => expect(result.current.getActorName("usr_1", "user")).toBe("Ada Lovelace"))

    expect(result.current).not.toBe(before)
  })

  it("a persona added by upsertWorkspacePersonaCache is visible without a bootstrap", async () => {
    await db.workspaceMetadata.put(makeMetadata())
    const { result } = renderHook(() => useActors(WORKSPACE))
    await waitFor(() => expect(result.current.getActorName("persona_1", "persona")).toBe("AI Companion"))

    await act(async () => {
      upsertWorkspacePersonaCache(WORKSPACE, makePersona("persona_1", "Ariadne"))
    })

    await waitFor(() => expect(result.current.getActorName("persona_1", "persona")).toBe("Ariadne"))
  })

  it("should resolve a host copy's name and emoji when no local persona or bot has the id", async () => {
    await db.workspaceMetadata.put(makeMetadata())
    await db.actorCopies.bulkPut([
      makeCopy("persona_host", "Host Persona", ":thread:"),
      makeCopy("bot_host", "Host Bot"),
    ])
    const { result } = renderHook(() => useActors(WORKSPACE))
    await waitFor(() => expect(result.current.getActorName("persona_host", "persona")).toBe("Host Persona"))

    expect({
      personaName: result.current.getActorName("persona_host", "persona"),
      personaInitials: result.current.getActorInitials("persona_host", "persona"),
      botName: result.current.getActorName("bot_host", "bot"),
      botInitials: result.current.getActorInitials("bot_host", "bot"),
      personaAvatar: result.current.getActorAvatar("persona_host", "persona"),
    }).toEqual({
      personaName: "Host Persona",
      personaInitials: "🧵",
      botName: "Host Bot",
      botInitials: "HB",
      personaAvatar: { fallback: "🧵" },
    })
  })

  it("should prefer the local persona and bot over a host copy when both carry the id", async () => {
    await db.workspaceMetadata.put(makeMetadata())
    await db.personas.put(makePersona("persona_1", "Ariadne"))
    await db.bots.put(makeBot("bot_1", "Deployer"))
    await db.actorCopies.bulkPut([makeCopy("persona_1", "Host Persona"), makeCopy("bot_1", "Host Bot")])
    const { result } = renderHook(() => useActors(WORKSPACE))

    await waitFor(() =>
      expect({
        persona: result.current.getActorName("persona_1", "persona"),
        bot: result.current.getActorName("bot_1", "bot"),
      }).toEqual({ persona: "Ariadne", bot: "Deployer" })
    )
  })

  it("findActorName resolves known personas, bots, copies and users, and returns null for unknown ones", async () => {
    await db.workspaceMetadata.put(makeMetadata())
    await db.workspaceUsers.put(makeUser("usr_1", "Ada"))
    await db.personas.put(makePersona("persona_1", "Ariadne"))
    await db.bots.put(makeBot("bot_1", "Deployer"))
    await db.actorCopies.put(makeCopy("persona_host", "Host Persona"))
    const { result } = renderHook(() => useActors(WORKSPACE))
    await waitFor(() => expect(result.current.findActorName("persona_1", "persona")).toBe("Ariadne"))

    const find = result.current.findActorName
    expect({
      user: find("usr_1", "user"),
      persona: find("persona_1", "persona"),
      bot: find("bot_1", "bot"),
      copy: find("persona_host", "persona"),
      system: find("usr_1", "system"),
      unknownUser: find("usr_missing", "user"),
      unknownPersona: find("persona_missing", "persona"),
      unknownBot: find("bot_missing", "bot"),
      noId: find(null, null),
    }).toEqual({
      user: "Ada",
      persona: "Ariadne",
      bot: "Deployer",
      copy: "Host Persona",
      system: "Threa",
      unknownUser: null,
      unknownPersona: null,
      unknownBot: null,
      noId: null,
    })
  })
})
