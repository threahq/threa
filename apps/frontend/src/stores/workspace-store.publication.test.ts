import { describe, it, expect, beforeEach } from "vitest"
import { db, type CachedWorkspace, type CachedWorkspaceUser } from "@/db"
import { ThreaDatabase, getActiveDb, setActiveDb } from "@/db/database"
import {
  getCachedWorkspaceTables,
  resetWorkspaceStoreCache,
  seedCacheFromIdb,
  seedWorkspaceCache,
} from "./workspace-store"

const WS = "ws_pub"

function makeWorkspace(): CachedWorkspace {
  return {
    id: WS,
    name: "Publication",
    slug: "publication",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    _cachedAt: Date.now(),
  }
}

function makeUser(name: string): CachedWorkspaceUser {
  return {
    id: "user_1",
    workspaceId: WS,
    workosUserId: "workos_1",
    email: "kris@example.com",
    role: "owner",
    slug: "kris",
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
    joinedAt: "2026-01-01T00:00:00Z",
    _cachedAt: Date.now(),
  }
}

function seed(users: CachedWorkspaceUser[], options?: { publish?: boolean }): void {
  seedWorkspaceCache(
    WS,
    {
      workspace: makeWorkspace(),
      users,
      streams: [],
      memberships: [],
      dmPeers: [],
      personas: [],
      bots: [],
    },
    options
  )
}

describe("seedWorkspaceCache publication gating", () => {
  beforeEach(async () => {
    resetWorkspaceStoreCache()
    await Promise.all([db.workspaces.clear(), db.workspaceUsers.clear(), db.workspaceMetadata.clear()])
  })

  it("seedWorkspaceCache with publish:false still advances the write-ordering version", async () => {
    // IDB holds the stale row; the cache is about to receive the fresh one from
    // a non-publishing seed while seedCacheFromIdb is mid-flight.
    await db.workspaces.put(makeWorkspace())
    await db.workspaceUsers.put(makeUser("Stale"))

    const idbSeed = seedCacheFromIdb(WS)
    seed([makeUser("Fresh")], { publish: false })
    await idbSeed

    expect(getCachedWorkspaceTables(WS).users?.map((u) => u.name)).toEqual(["Fresh"])
  })

  it("should not publish the outgoing account rows when the account switches during seedCacheFromIdb", async () => {
    const previous = getActiveDb()
    const outgoing = new ThreaDatabase("workspace_store_outgoing")
    const incoming = new ThreaDatabase("workspace_store_incoming")
    try {
      await outgoing.workspaces.put(makeWorkspace())
      await outgoing.workspaceUsers.put(makeUser("Outgoing viewer"))
      setActiveDb(outgoing)

      const seeding = seedCacheFromIdb(WS)
      setActiveDb(incoming)
      resetWorkspaceStoreCache()
      const seeded = await seeding

      expect({ seeded, users: getCachedWorkspaceTables(WS).users }).toEqual({ seeded: false, users: undefined })
    } finally {
      setActiveDb(previous)
      await outgoing.delete()
      await incoming.delete()
    }
  })
})
