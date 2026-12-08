import { describe, it, expect, beforeEach, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import { useActors } from "./use-actors"
import type { User, Bot } from "@threahq/types"
import type { CachedWorkspaceUser, CachedPersona, CachedBot } from "@/db"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as useWorkspaceEmojiModule from "./use-workspace-emoji"

// Mutable test data — set in beforeEach, read by the mocked store hooks
let mockUsers: CachedWorkspaceUser[] = []
let mockPersonas: CachedPersona[] = []
let mockBots: CachedBot[] = []

function createTestWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children)
  }
}

function createMember(overrides: Partial<User> & { _cachedAt?: number } = {}): CachedWorkspaceUser {
  return {
    id: "mem_123",
    workspaceId: "ws_123",
    workosUserId: "workos_user_123",
    email: "test@example.com",
    role: "member",
    slug: "test-user",
    name: "Test User",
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
    joinedAt: "2024-01-01T00:00:00.000Z",
    _cachedAt: Date.now(),
    ...overrides,
  }
}

function createPersona(overrides: Partial<CachedPersona> = {}): CachedPersona {
  return {
    id: "persona_123",
    workspaceId: "ws_123",
    slug: "test-persona",
    name: "Test Persona",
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
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    _cachedAt: Date.now(),
    ...overrides,
  }
}

function createBot(overrides: Partial<Bot> & { _cachedAt?: number } = {}): CachedBot {
  return {
    id: "bot_123",
    workspaceId: "ws_123",
    type: "shared",
    ownerUserId: null,
    traits: [],
    slug: null,
    name: "Test Bot",
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    archivedAt: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    _cachedAt: Date.now(),
    ...overrides,
  }
}

describe("useActors", () => {
  const workspaceId = "ws_123"
  let queryClient: QueryClient

  beforeEach(() => {
    vi.restoreAllMocks()
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    mockUsers = []
    mockPersonas = []
    mockBots = []

    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockImplementation(() => mockUsers)
    vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockImplementation(() => mockPersonas)
    vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockImplementation(() => mockBots)
    vi.spyOn(workspaceStoreModule, "useWorkspaceActorCopies").mockReturnValue([])
    vi.spyOn(useWorkspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue({
      toEmoji: (shortcode: string) => {
        if (shortcode === ":thread:") return "🧵"
        return undefined
      },
    } as unknown as ReturnType<typeof useWorkspaceEmojiModule.useWorkspaceEmoji>)
  })

  describe("getActorName", () => {
    it("should return user display name when found", () => {
      mockUsers = [createMember({ id: "mem_123", name: "John Doe" })]

      const { result } = renderHook(() => useActors(workspaceId), {
        wrapper: createTestWrapper(queryClient),
      })
      expect(result.current.getActorName("mem_123", "user")).toBe("John Doe")
    })

    it("should return persona name for persona actor type", () => {
      mockPersonas = [createPersona({ id: "persona_123", slug: "ariadne", name: "Ariadne", avatarEmoji: "🧵" })]

      const { result } = renderHook(() => useActors(workspaceId), {
        wrapper: createTestWrapper(queryClient),
      })
      expect(result.current.getActorName("persona_123", "persona")).toBe("Ariadne")
    })

    it("should return bot name for bot actor type", () => {
      mockBots = [createBot({ id: "bot_123", name: "MyBot" })]

      const { result } = renderHook(() => useActors(workspaceId), {
        wrapper: createTestWrapper(queryClient),
      })
      expect(result.current.getActorName("bot_123", "bot")).toBe("MyBot")
    })
  })

  describe("getActorAvatar persona image", () => {
    it("passes a custom persona's uploaded avatar through as a served URL", () => {
      mockPersonas = [
        createPersona({
          id: "persona_c1",
          slug: "researcher",
          name: "Researcher",
          managedBy: "workspace",
          avatarUrl: `avatars/${workspaceId}/personas/persona_c1/1720000000000`,
        }),
      ]
      const { result } = renderHook(() => useActors(workspaceId), {
        wrapper: createTestWrapper(queryClient),
      })
      const info = result.current.getActorAvatar("persona_c1", "persona")
      expect(info.slug).toBe("researcher")
      expect(info.avatarUrl).toBe(`/api/workspaces/${workspaceId}/personas/persona_c1/avatar/1720000000000.64.webp`)
    })
  })

  describe("getActorAvatar status", () => {
    it("masks an expired status", () => {
      const expired = new Date(Date.now() - 60_000).toISOString()
      mockUsers = [
        createMember({ id: "mem_123", statusEmoji: ":thread:", statusText: "Old", statusExpiresAt: expired }),
      ]

      const { result } = renderHook(() => useActors(workspaceId), {
        wrapper: createTestWrapper(queryClient),
      })
      expect(result.current.getActorAvatar("mem_123", "user").status).toBeUndefined()
    })
  })

  describe("getActorAvatar dnd", () => {
    it("flags do-not-disturb for an active status that pauses notifications", () => {
      const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()
      mockUsers = [
        createMember({
          id: "mem_123",
          statusEmoji: ":no_bell:",
          statusText: "Do not disturb",
          statusExpiresAt: future,
          statusPausesNotifications: true,
        }),
      ]

      const { result } = renderHook(() => useActors(workspaceId), {
        wrapper: createTestWrapper(queryClient),
      })
      expect(result.current.getActorAvatar("mem_123", "user").dnd).toEqual({ until: future, source: "status" })
    })

    it("does not flag do-not-disturb for an elapsed manual pause", () => {
      const past = new Date(Date.now() - 60_000).toISOString()
      mockUsers = [createMember({ id: "mem_123", notificationsPausedUntil: past })]

      const { result } = renderHook(() => useActors(workspaceId), {
        wrapper: createTestWrapper(queryClient),
      })
      expect(result.current.getActorAvatar("mem_123", "user").dnd).toBeUndefined()
    })
  })
})
