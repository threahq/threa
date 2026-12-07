import type { Readable } from "node:stream"
import { z } from "zod"
import type { Request, Response } from "express"
import { setAuditSubjects } from "../access-log"
import { isValidIanaTimezone } from "../../lib/temporal"
import { sendBootstrapJson } from "../../lib/observability"
import type { WorkspaceService } from "./service"
import type { StreamReadService, StreamService } from "../streams"
import type { UserPreferencesService } from "../user-preferences"
import type { WorkspaceSettingsService } from "../workspace-settings"
import type { FeatureFlagService } from "../feature-flags"
import type { PlatformAdminService } from "../platform-admin"
import type { SidebarConfigService } from "../sidebar-config"
import type { BoardViewService } from "../board-views"
import type { InvitationService } from "../invitations"
import type { WorkspaceIntegrationService } from "../workspace-integrations"
import type { ActivityService } from "../activity"
import type { OnboardingService } from "../onboarding"
import type { CommandAvailabilityService } from "../commands"
import type { AvatarService } from "./avatar-service"
import type { LabelService, LabelAssignmentService } from "../labels"
import { getEmojiList, listCustomEmojiEntries } from "../emoji"
import { SyncLogRepository } from "../sync"
import { BotRepository, serializeBot } from "../public-api"
import { AgentSessionRepository } from "../agents"
import { projectActiveAgentSessions } from "./active-agent-sessions"
import { ActorCopyRepository } from "./actor-copy-repository"
import { StreamConnectionRepository } from "../stream-connections"
import { displayNameFromWorkos, type WorkosOrgService } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"
import { validateRequest } from "../../lib/validation"
import { setStatusSchema, setNotificationPauseSchema } from "../../lib/schemas"
import {
  parseJwtPermissions,
  permissionsForRole,
  WORKSPACE_PERMISSION_SCOPES,
  LabelActorTypes,
  type WorkspacePermissionSlug,
  type StreamReadFrontier,
  updateWorkspaceSchema,
  workspaceNameSchema,
} from "@threahq/types"

const createWorkspaceSchema = z.object({
  name: workspaceNameSchema,
  // Seeds the workspace's billing timezone from the creator's device.
  timezone: z.string().refine(isValidIanaTimezone, { message: "must be a valid IANA timezone identifier" }).optional(),
})

const completeUserSetupSchema = z.object({
  name: z.string().min(1, "name is required").optional(),
  slug: z.string().optional(),
  timezone: z.string().min(1, "timezone is required"),
  locale: z.string().min(1, "locale is required"),
})

const updateProfileSchema = z.object({
  name: z.string().min(1, "name is required").max(100).optional(),
  description: z.string().max(500).nullable().optional(),
  pronouns: z.string().max(50).nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
  githubUsername: z.string().max(39).nullable().optional(),
})

const checkSlugAvailableSchema = z.object({
  slug: z.string().min(1, "slug query parameter is required"),
})

const clearInboxSchema = z.object({
  streamIds: z.array(z.string().min(1)).min(1).max(500),
})

export { createWorkspaceSchema }

interface Dependencies {
  workspaceService: WorkspaceService
  streamService: StreamService
  streamReadService: StreamReadService
  userPreferencesService: UserPreferencesService
  workspaceSettingsService: WorkspaceSettingsService
  featureFlagService: FeatureFlagService
  platformAdminService: PlatformAdminService
  sidebarConfigService: SidebarConfigService
  boardViewService: BoardViewService
  invitationService: InvitationService
  workspaceIntegrationService: WorkspaceIntegrationService
  activityService?: ActivityService
  commandAvailabilityService: CommandAvailabilityService
  avatarService: AvatarService
  labelService: LabelService
  labelAssignmentService: LabelAssignmentService
  onboardingService: OnboardingService
  workosOrgService: WorkosOrgService
  callService?: import("../calls").CallService
  pool: import("pg").Pool
  analytics: { posthogToken: string; posthogHost: string } | null
  /** This backend's region; null in single-region dev. */
  region: string | null
}

export function createWorkspaceHandlers({
  workspaceService,
  streamService,
  streamReadService,
  userPreferencesService,
  workspaceSettingsService,
  featureFlagService,
  platformAdminService,
  sidebarConfigService,
  boardViewService,
  invitationService,
  workspaceIntegrationService,
  activityService,
  commandAvailabilityService,
  avatarService,
  labelService,
  labelAssignmentService,
  onboardingService,
  workosOrgService,
  callService,
  pool,
  analytics,
  region,
}: Dependencies) {
  const withRegion = <T extends object>(workspace: T) => (region ? { ...workspace, region } : workspace)

  return {
    async list(req: Request, res: Response) {
      // Pre-workspace route: uses WorkOS identity (no workspace user context yet)
      const workosUserId = req.workosUserId!
      const workspaces = await workspaceService.getWorkspacesByWorkosUserId(workosUserId)
      res.json({ workspaces })
    },

    async get(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const workspace = await workspaceService.getWorkspaceById(workspaceId)

      if (!workspace) {
        return res.status(404).json({ error: "Workspace not found" })
      }

      res.json({ workspace: withRegion(workspace) })
    },

    async update(req: Request, res: Response) {
      const { name } = validateRequest(updateWorkspaceSchema, req.body)
      const workspace = await workspaceService.renameWorkspace(req.workspaceId!, name)
      res.json({ workspace: withRegion(workspace) })
    },

    async uploadIcon(req: Request, res: Response) {
      if (!req.file) {
        throw new HttpError("No file uploaded", { status: 400, code: "NO_FILE" })
      }
      const workspace = await workspaceService.setIcon(req.workspaceId!, req.file.buffer)
      res.json({ workspace: withRegion(workspace) })
    },

    async removeIcon(req: Request, res: Response) {
      const workspace = await workspaceService.removeIcon(req.workspaceId!)
      res.json({ workspace: withRegion(workspace) })
    },

    async serveIconFile(req: Request, res: Response) {
      const { workspaceId, file } = req.params
      if (!workspaceId || !file) {
        return res.status(404).end()
      }
      // The backoffice draws workspace icons from its own origin.
      res.set("Cross-Origin-Resource-Policy", "cross-origin")
      await serveImmutableWebp(res, () => avatarService.streamWorkspaceIconFile({ workspaceId, file }))
    },

    async create(req: Request, res: Response) {
      // Pre-workspace route: uses WorkOS identity (no workspace user context yet)
      const workosUserId = req.workosUserId!
      const authUser = req.authUser

      const data = validateRequest(createWorkspaceSchema, req.body)

      if (!authUser) {
        throw new HttpError("Not authenticated", { status: 401, code: "NOT_AUTHENTICATED" })
      }

      const userName = displayNameFromWorkos(authUser)
      const workspace = await workspaceService.createWorkspace({
        name: data.name,
        workosUserId,
        email: authUser.email,
        userName,
        timezone: data.timezone,
      })

      res.status(201).json({ workspace })
    },

    async getUsers(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const users = await workspaceService.getUsers(workspaceId, { kind: "user", userId: req.user!.id })
      res.json({ users })
    },

    async bootstrap(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const startedAt = Date.now()
      setAuditSubjects(res, [{ type: "workspace", id: workspaceId }])

      // Read the sync-log head BEFORE the snapshot queries below: every
      // projection then observes a DB state at or after this read, so the
      // snapshot reflects everything `<= syncHead` (read-before-stamp). The
      // client seeds its sync cursor here on first connect, making the connect
      // bootstrap the single authority for `<= head` — catch-up starts at head
      // instead of a stale cursor that would collapse into a second bootstrap.
      const { head: syncHead } = await SyncLogRepository.getHeadAndRetainedFrom(pool, workspaceId)

      const [
        workspace,
        users,
        streams,
        personas,
        bots,
        actorCopies,
        emojiWeights,
        userPreferences,
        workspaceSettings,
        featureFlags,
        viewerIsPlatformAdmin,
        sidebarConfig,
        boardViews,
        dmPeers,
        labels,
        labelAssignments,
        configuredToolCategories,
        runningSessions,
        archivedStreams,
        inboxHeldStreamIds,
        onboardingStreamId,
        customEmojis,
        otherWorkspaces,
      ] = await Promise.all([
        workspaceService.getWorkspaceById(workspaceId),
        workspaceService.getUsers(workspaceId, { kind: "user", userId }),
        streamService.listWithPreviews(workspaceId, userId),
        workspaceService.getPersonasForWorkspace(workspaceId, userId),
        BotRepository.listVisibleTo(pool, workspaceId, userId),
        ActorCopyRepository.listByWorkspace(pool, workspaceId),
        workspaceService.getEmojiWeights(workspaceId, userId),
        userPreferencesService.getPreferences(workspaceId, userId),
        workspaceSettingsService.getSettings(workspaceId),
        featureFlagService.getFlagLayers(workspaceId, req.user!.workosUserId),
        platformAdminService.hasAccess(workspaceId, req.user!.workosUserId),
        sidebarConfigService.getConfig(workspaceId, userId),
        boardViewService.list(workspaceId, userId),
        streamService.listDmPeers(workspaceId, userId),
        labelService.listForActor(workspaceId, userId),
        labelAssignmentService.listForViewer(workspaceId, { type: LabelActorTypes.USER, id: userId }),
        // Which agent tool categories the workspace has tooling for — drives the
        // scratchpad tool-policy picker (including the at-creation control, which
        // has no stream bootstrap yet).
        workspaceIntegrationService.getAvailableToolCategories(workspaceId),
        AgentSessionRepository.listRunningByWorkspace(pool, workspaceId),
        // Archived roots are pruned from `streams`; the client persists these
        // slim rows so archival survives reloads (drafts filters, saved/activity
        // name resolution).
        streamService.listArchivedStreams(workspaceId, userId),
        streamService.listInboxHeldStreamIds(workspaceId, userId),
        onboardingService.findMeetAriadneStreamId(workspaceId, userId),
        listCustomEmojiEntries(pool, workspaceId),
        StreamConnectionRepository.listOtherWorkspaces(pool, workspaceId),
      ])

      if (!workspace) {
        return res.status(404).json({ error: "Workspace not found" })
      }

      // Resolve DM display names — viewer-dependent, so computed at bootstrap time
      // Archived DMs are excluded from dmPeers (listDmPeersForMember filters
      // archived), so the client can't resolve their names peer-side; bake the
      // viewer-dependent name onto the archived rows too so saved/activity
      // labels survive a reload.
      const [resolvedStreams, resolvedArchivedStreams] = await Promise.all([
        streamService.resolveDmDisplayNames(workspaceId, streams, users, userId),
        streamService.resolveDmDisplayNames(workspaceId, archivedStreams, users, userId),
      ])

      const streamMemberships = await streamService.getMembershipsBatch(
        workspaceId,
        resolvedStreams.map((s) => s.id),
        userId
      )

      // Read frontier per member stream. stream_read_state is the sole source:
      // every member stream resolves, and a stream with no row is never-read
      // (NULL watermark). Unread counts, watermark sequences, and the overlay
      // derivation below all source from this.
      const membershipStreamIds = streamMemberships.map((m) => m.streamId)
      const effectiveReadState = await streamService.getEffectiveReadState(workspaceId, userId, membershipStreamIds)

      // Inbox arrival order: candidates are held streams plus every member
      // stream (the arrival lookup itself drops streams with nothing unread).
      const inboxArrivalCandidateIds = [...new Set([...membershipStreamIds, ...inboxHeldStreamIds])]
      const [unreadCountsMap, activityCounts, unreadActivities, inboxArrivedAtDates, mutedStreamIds] =
        await Promise.all([
          streamService.getUnreadCounts(
            workspaceId,
            streamMemberships.map((m) => ({
              streamId: m.streamId,
              memberId: userId,
              lastReadEventId: effectiveReadState.get(m.streamId)?.lastReadEventId ?? null,
            }))
          ),
          activityService?.getUnreadCounts(userId, workspaceId),
          activityService?.listFeed(userId, workspaceId, { unreadOnly: true, othersOnly: true, limit: 200 }),
          streamService.getInboxArrivedAt(workspaceId, userId, inboxArrivalCandidateIds),
          streamService.listMutedStreamIds(workspaceId, membershipStreamIds, userId),
        ])
      const inboxArrivedAt: Record<string, string> = {}
      for (const [streamId, arrivedAt] of Object.entries(inboxArrivedAtDates)) {
        inboxArrivedAt[streamId] = arrivedAt.toISOString()
      }
      const unreadCounts: Record<string, number> = {}
      const messageCounts: Record<string, number> = {}
      for (const [streamId, counts] of unreadCountsMap) {
        unreadCounts[streamId] = counts.unreadCount
        messageCounts[streamId] = counts.totalCount
      }

      // Sparse read overlay: the per-stream
      // set of individually-read messages above each watermark. `unreadCounts`
      // above is already net of the overlay; the client also needs the raw ids
      // (to render row read state) and each watermark's sequence (to place the
      // read frontier against the overlay).
      const watermarkEventIds = new Set<string>()
      for (const effective of effectiveReadState.values()) {
        if (effective.lastReadEventId) watermarkEventIds.add(effective.lastReadEventId)
      }
      const [readOverlayMap, watermarkSequences] = await Promise.all([
        streamService.getReadOverlayForMember(workspaceId, userId, membershipStreamIds),
        streamService.getSequencesByEventIds(workspaceId, [...watermarkEventIds]),
      ])
      const readMessageIds: Record<string, string[]> = {}
      for (const [streamId, ids] of readOverlayMap) {
        if (ids.length > 0) readMessageIds[streamId] = ids
      }
      // The read frontier per member stream. EVERY member stream gets an entry: a
      // null lastReadEventId is an authoritative explicit frontier (position before
      // the first message), which clients must distinguish from an absent entry.
      const streamReadState: Record<string, StreamReadFrontier> = {}
      for (const m of streamMemberships) {
        const effective = effectiveReadState.get(m.streamId)
        const lastReadEventId = effective?.lastReadEventId ?? null
        const lastReadAt = effective?.lastReadAt ?? null
        streamReadState[m.streamId] = {
          lastReadEventId,
          lastReadSequence: lastReadEventId ? (watermarkSequences.get(lastReadEventId) ?? null) : null,
          lastReadAt: lastReadAt ? lastReadAt.toISOString() : null,
        }
      }

      const mentionCounts: Record<string, number> = {}
      const activityCountsPerStream: Record<string, number> = {}
      if (activityCounts) {
        for (const [streamId, count] of activityCounts.mentionsByStream) {
          mentionCounts[streamId] = count
        }
        for (const [streamId, count] of activityCounts.totalByStream) {
          activityCountsPerStream[streamId] = count
        }
      }

      // Running agent sessions → sidebar activity seed. Access-filter to the
      // viewer's sidebar roots (INV-62: `resolvedStreams` is already the viewer's
      // accessible stream set, so a session whose root isn't in it is invisible
      // and dropped). Resolve the persona/bot display name from the lists already
      // fetched above.
      const accessibleRootIds = new Set(resolvedStreams.map((s) => s.id))
      const agentNameById = new Map<string, string>()
      for (const persona of personas) agentNameById.set(persona.id, persona.name)
      for (const bot of bots) agentNameById.set(bot.id, bot.name)
      const activeAgentSessions = projectActiveAgentSessions(runningSessions, accessibleRootIds, agentNameById)

      // Live calls in the viewer's accessible streams → sidebar call-dot seed
      // (roadmap 1.4). Access-filtered by the same accessible-stream set as the
      // agent-session seed (INV-62). Absent when calls are unconfigured.
      const activeCalls = callService
        ? await callService.listWorkspaceActiveCalls({
            workspaceId,
            accessibleStreamIds: [...accessibleRootIds],
          })
        : []

      const commands = commandAvailabilityService.listWorkspaceCommands()

      // The WorkOS JWT carries `permissions` once authz rollout is active.
      // Distinguish "claim absent" (older tokens / OAuth callback path) from
      // "claim present but empty" — only the former triggers the role-derived
      // fallback. An empty array means WorkOS deliberately granted nothing,
      // and falling back would silently escalate privilege.
      const userRole = req.user!.role
      const rawPermissions = req.authUser!.permissions
      const viewerPermissions: WorkspacePermissionSlug[] =
        rawPermissions === null ? permissionsForRole(userRole) : parseJwtPermissions(rawPermissions)

      const invitations = viewerPermissions.includes(WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)
        ? await invitationService.listInvitations(workspaceId)
        : undefined

      sendBootstrapJson(res, "workspace", startedAt, {
        workspace: withRegion(workspace),
        users,
        streams: resolvedStreams,
        archivedStreams: resolvedArchivedStreams,
        streamMemberships,
        streamReadState,
        readMessageIds,
        inboxHeldStreamIds,
        inboxArrivedAt,
        onboardingStreamId,
        personas,
        bots: bots.map(serializeBot),
        actorCopies,
        otherWorkspaces,
        emojis: [...getEmojiList(), ...customEmojis],
        emojiWeights,
        commands,
        unreadCounts,
        messageCounts,
        mentionCounts,
        activityCounts: activityCountsPerStream,
        unreadActivityCount: activityCounts?.total ?? 0,
        unreadActivities: unreadActivities ?? [],
        mutedStreamIds,
        dmPeers,
        userPreferences,
        workspaceSettings,
        featureFlags,
        analytics,
        sidebarConfig,
        boardViews,
        labels,
        labelAssignments,
        invitations,
        viewerPermissions,
        viewerIsPlatformAdmin,
        configuredToolCategories,
        activeAgentSessions,
        activeCalls,
        syncHead: syncHead.toString(),
      })
    },

    async markAllAsRead(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { updatedStreamIds, frontiers } = await streamService.markAllAsRead(workspaceId, userId)

      await activityService?.markAllAsRead(userId, workspaceId)

      res.json({ updatedStreamIds, frontiers })
    },

    async clearInbox(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamIds } = validateRequest(clearInboxSchema, req.body)

      const { clearedStreamIds, frontiers } = await streamReadService.clearInbox(workspaceId, userId, streamIds)

      res.json({ clearedStreamIds, frontiers })
    },

    async completeUserSetup(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(completeUserSetupSchema, req.body)

      const user = await workspaceService.completeUserSetup(userId, workspaceId, data)

      res.json({ user })
    },

    async checkSlugAvailability(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const userId = req.user!.id

      const query = validateRequest(checkSlugAvailableSchema, req.query)

      const available = await workspaceService.isSlugAvailable(workspaceId, query.slug, userId)
      res.json({ available })
    },

    async updateProfile(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(updateProfileSchema, req.body)

      const user = await workspaceService.updateUserProfile(userId, workspaceId, data)
      res.json({ user })
    },

    async setStatus(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(setStatusSchema, req.body)

      const user = await workspaceService.setUserStatus(userId, workspaceId, {
        statusEmoji: data.emoji,
        statusText: data.text,
        statusExpiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
        statusPausesNotifications: data.pausesNotifications,
      })
      res.json({ user })
    },

    async clearStatus(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const user = await workspaceService.setUserStatus(userId, workspaceId, {
        statusEmoji: null,
        statusText: null,
        statusExpiresAt: null,
        statusPausesNotifications: false,
      })
      res.json({ user })
    },

    async pauseNotifications(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(setNotificationPauseSchema, req.body)

      const user = await workspaceService.setNotificationPause(userId, workspaceId, {
        until: data.until ? new Date(data.until) : null,
      })
      res.json({ user })
    },

    async resumeNotifications(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const user = await workspaceService.clearNotificationPause(userId, workspaceId)
      res.json({ user })
    },

    async uploadAvatar(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      if (!req.file?.buffer) {
        return res.status(400).json({ error: "No file uploaded" })
      }

      const user = await workspaceService.uploadAvatar(userId, workspaceId, req.file.buffer)
      res.json({ user })
    },

    async removeAvatar(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const user = await workspaceService.removeUserAvatar(userId, workspaceId)
      res.json({ user })
    },

    async serveAvatarFile(req: Request, res: Response) {
      const { workspaceId, userId, file } = req.params
      if (!workspaceId || !userId || !file) {
        return res.status(404).end()
      }
      await serveImmutableWebp(res, () => avatarService.streamAvatarFile({ workspaceId, userId, file }))
    },
  }
}

async function serveImmutableWebp(res: Response, open: () => Promise<Readable | null>) {
  try {
    const stream = await open()
    if (!stream) return res.status(404).end()

    res.set("Content-Type", "image/webp")
    res.set("Cache-Control", "public, max-age=31536000, immutable")
    stream.on("error", () => {
      if (!res.headersSent) {
        res.status(500).end()
      } else {
        // Aborting keeps a truncated body from reading as a complete, immutably cached file.
        res.destroy()
      }
    })
    stream.pipe(res)
  } catch {
    res.status(404).end()
  }
}
