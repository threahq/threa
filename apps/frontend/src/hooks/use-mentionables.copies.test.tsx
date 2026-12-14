import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as authModule from "@/auth"
import { ServicesProvider, type StreamService } from "@/contexts"
import { clearAllCachedData, db, type CachedPersona } from "@/db"
import { seedWorkspaceUser } from "@/test/workspace-rows"
import { useMentionables, useMentionStreamContext, type MentionStreamContext } from "./use-mentionables"
import { streamKeys } from "./use-streams"

const WORKSPACE_ID = "ws_1"

function wrapper({ children }: { children: ReactNode }) {
  return createElement(
    MemoryRouter,
    { initialEntries: [`/w/${WORKSPACE_ID}`] },
    createElement(Routes, undefined, createElement(Route, { path: "/w/:workspaceId", element: children }))
  )
}

describe("useMentionables host user copies", () => {
  beforeEach(async () => {
    await clearAllCachedData()
    vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_usr_local" } as ReturnType<typeof authModule.useUser>)
  })

  afterEach(() => vi.restoreAllMocks())

  it("should offer a local user and leave out a copy of a host user when listing who to mention", async () => {
    await seedWorkspaceUser(WORKSPACE_ID, "usr_local", "Lena Local")
    await seedWorkspaceUser(WORKSPACE_ID, "usr_copy", "Hosted Hazel")
    await db.workspaceUsers.update([WORKSPACE_ID, "usr_copy"], { originWorkspaceId: "ws_host" })

    const { result } = renderHook(() => useMentionables(), { wrapper })

    await waitFor(() =>
      expect(result.current.mentionables.filter((m) => m.type === "user").map((m) => m.id)).toEqual(["usr_local"])
    )
  })

  it("should keep a former member resolvable for their old mentions and search, marked so new mentions skip them", async () => {
    await seedWorkspaceUser(WORKSPACE_ID, "usr_local", "Lena Local")
    await seedWorkspaceUser(WORKSPACE_ID, "usr_removed", "Rob Removed")
    await db.workspaceUsers.update([WORKSPACE_ID, "usr_removed"], { membershipEnded: "removed" })

    const { result } = renderHook(() => useMentionables(), { wrapper })

    await waitFor(() =>
      expect(
        result.current.mentionables
          .filter((m) => m.type === "user")
          .map((m) => ({ id: m.id, formerMember: m.formerMember ?? false }))
      ).toEqual([
        { id: "usr_local", formerMember: false },
        { id: "usr_removed", formerMember: true },
      ])
    )
  })
})

async function seedLocalUserAndPartnerCopy() {
  await db.transaction("rw", db.workspaceUsers, async () => {
    await seedWorkspaceUser(WORKSPACE_ID, "usr_local", "Lena Local")
    await seedWorkspaceUser(WORKSPACE_ID, "usr_copy", "Partner Petra")
    await db.workspaceUsers.update([WORKSPACE_ID, "usr_copy"], { originWorkspaceId: "ws_partner" })
  })
}

describe("useMentionables connected workspace copies", () => {
  const sharedChannel: MentionStreamContext = {
    streamType: "channel",
    connectedWorkspaceIds: new Set(["ws_partner"]),
  }

  beforeEach(async () => {
    await clearAllCachedData()
    vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_usr_local" } as ReturnType<typeof authModule.useUser>)
    await seedLocalUserAndPartnerCopy()
  })

  afterEach(() => vi.restoreAllMocks())

  it("should list a copy of a connected workspace's user when the stream is shared with that workspace", async () => {
    const { result } = renderHook(() => useMentionables(sharedChannel), { wrapper })

    await waitFor(() =>
      expect(
        result.current.mentionables
          .filter((m) => m.type === "user")
          .map((m) => m.id)
          .sort()
      ).toEqual(["usr_copy", "usr_local"])
    )
  })

  it("should leave out a connected workspace's copy when listing who to invite", async () => {
    const { result } = renderHook(() => useMentionables({ ...sharedChannel, inviteMode: true, memberIds: new Set() }), {
      wrapper,
    })

    await waitFor(() =>
      expect(result.current.mentionables.filter((m) => m.type === "user").map((m) => m.id)).toEqual(["usr_local"])
    )
  })
})

const ariadne: CachedPersona = {
  id: "persona_ariadne",
  workspaceId: WORKSPACE_ID,
  slug: "ariadne",
  name: "Ariadne",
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

describe("useMentionStreamContext connected workspaces", () => {
  let queryClient: QueryClient

  function contextWrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ServicesProvider, {
        services: { streams: {} as StreamService },
        children: wrapper({ children }),
      })
    )
  }

  function seedBootstrap(streamId: string, bootstrap: Record<string, unknown>) {
    queryClient.setQueryData(streamKeys.bootstrap(WORKSPACE_ID, streamId), {
      members: [],
      botMemberIds: [],
      ...bootstrap,
    })
  }

  beforeEach(async () => {
    await clearAllCachedData()
    queryClient = new QueryClient()
    vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_usr_local" } as ReturnType<typeof authModule.useUser>)
    await seedLocalUserAndPartnerCopy()
  })

  afterEach(() => vi.restoreAllMocks())

  it("should list a connected workspace's copy when the stream's bootstrap names that workspace", async () => {
    seedBootstrap("stream_shared", { connectedWorkspaces: [{ id: "ws_partner", name: "Globex" }] })

    const { result } = renderHook(
      () => useMentionables(useMentionStreamContext(WORKSPACE_ID, { id: "stream_shared", type: "channel" })),
      { wrapper: contextWrapper }
    )

    await waitFor(() =>
      expect(
        result.current.mentionables
          .filter((m) => m.type === "user")
          .map((m) => m.id)
          .sort()
      ).toEqual(["usr_copy", "usr_local"])
    )
  })

  it("should hide personas when the stream is a copy of another workspace's channel", async () => {
    seedBootstrap("stream_copy", {})
    seedBootstrap("stream_local", {})
    await db.personas.put(ariadne)

    const { result } = renderHook(
      () => ({
        copy: useMentionables(
          useMentionStreamContext(WORKSPACE_ID, { id: "stream_copy", type: "channel", originWorkspaceId: "ws_host" })
        ),
        local: useMentionables(useMentionStreamContext(WORKSPACE_ID, { id: "stream_local", type: "channel" })),
      }),
      { wrapper: contextWrapper }
    )

    const personaIds = (mentionables: { type: string; id: string }[]) =>
      mentionables.filter((m) => m.type === "persona").map((m) => m.id)
    await waitFor(() =>
      expect({
        copy: personaIds(result.current.copy.mentionables),
        local: personaIds(result.current.local.mentionables),
      }).toEqual({ copy: [], local: ["persona_ariadne"] })
    )
  })
})
