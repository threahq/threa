import { beforeEach, describe, expect, it } from "vitest"
import { clearAllCachedData, db } from "./database"
import { hasSeededWorkspaceCache, seedWorkspaceCache } from "@/stores/workspace-store"

describe("clearAllCachedData", () => {
  beforeEach(async () => {
    await clearAllCachedData()
  })

  it("clears the in-memory workspace cache alongside IndexedDB", async () => {
    seedWorkspaceCache("workspace_1", {
      workspace: {
        id: "workspace_1",
        name: "Workspace",
        slug: "workspace",
        createdAt: "2026-03-01T10:00:00Z",
        updatedAt: "2026-03-01T10:00:00Z",
        _cachedAt: Date.now(),
      },
      users: [
        {
          id: "user_1",
          workspaceId: "workspace_1",
          workosUserId: "workos_1",
          email: "kris@example.com",
          role: "owner",
          slug: "kris",
          name: "Kris",
          description: null,
          avatarUrl: null,
          timezone: "Europe/Stockholm",
          locale: "en",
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
          _cachedAt: Date.now(),
        },
      ],
      streams: [],
      memberships: [],
      dmPeers: [],
      personas: [],
      bots: [],
      unreadState: {
        id: "workspace_1",
        workspaceId: "workspace_1",
        unreadCounts: {},
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        mutedStreamIds: [],
        _cachedAt: Date.now(),
      },
      userPreferences: {
        id: "workspace_1",
        workspaceId: "workspace_1",
        userId: "user_1",
        theme: "system",
        sendMode: "enter",
        _cachedAt: Date.now(),
      },
      metadata: {
        id: "workspace_1",
        workspaceId: "workspace_1",
        emojis: [],
        emojiWeights: {},
        commands: [],
        _cachedAt: Date.now(),
      },
    })
    await db.workspaces.put({
      id: "workspace_1",
      name: "Workspace",
      slug: "workspace",
      createdAt: "2026-03-01T10:00:00Z",
      updatedAt: "2026-03-01T10:00:00Z",
      _cachedAt: Date.now(),
    })

    expect(hasSeededWorkspaceCache("workspace_1")).toBe(true)

    await clearAllCachedData()

    expect(await db.workspaces.count()).toBe(0)
    expect(hasSeededWorkspaceCache("workspace_1")).toBe(false)
  })

  it("should clear e2eKeys and e2eDeviceKeys but keep drafts, composer pointers, pendingMessages and uploadJobs when clearAllCachedData runs", async () => {
    const workspaceId = "workspace_1"
    await db.e2eKeys.put({ id: "key_1", workspaceId, userId: "user_1" } as never)
    await db.e2eDeviceKeys.put({ id: "device_1", workspaceId, userId: "user_1" } as never)
    await db.drafts.put({
      id: "draft_1",
      workspaceId,
      scope: "stream:stream_1",
      contentJson: { type: "doc", content: [] },
      attachments: [],
      clientUpdatedAt: 1,
    })
    await db.composerLoaded.put({ workspaceId, scope: "stream:stream_1", draftId: "draft_1" } as never)
    await db.composerTarget.put({ workspaceId, host: "stream:stream_1", scope: "board:reply:conv_1" })
    await db.pendingMessages.put({ clientId: "temp_1", streamId: "stream_1", createdAt: 1 } as never)
    await db.uploadJobs.put({ attachmentId: "attach_1", workspaceId } as never)

    await clearAllCachedData()

    expect({
      e2eKeys: await db.e2eKeys.count(),
      e2eDeviceKeys: await db.e2eDeviceKeys.count(),
      drafts: await db.drafts.count(),
      composerLoaded: await db.composerLoaded.count(),
      composerTarget: await db.composerTarget.count(),
      pendingMessages: await db.pendingMessages.count(),
      uploadJobs: await db.uploadJobs.count(),
    }).toEqual({
      e2eKeys: 0,
      e2eDeviceKeys: 0,
      drafts: 1,
      composerLoaded: 1,
      composerTarget: 1,
      pendingMessages: 1,
      uploadJobs: 1,
    })
  })
})
