import { z } from "zod"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import {
  KNOWLEDGE_TYPES,
  MEMO_ABSTRACT_MAX_CHARS,
  MEMO_KEY_POINTS_MAX,
  MEMO_SCOPES,
  MEMO_STATUSES,
  MEMO_TAGS_MAX,
  MEMO_TITLE_MAX_CHARS,
  MEMO_TYPES,
} from "@threahq/types"
import type {
  Memo,
  MemoExplorerDetail,
  MemoExplorerPermissions,
  MemoExplorerResult,
  MemoExplorerService,
} from "@threahq/memory"
import { HttpError } from "../../lib/errors"
import { resolveUserAccessibleStreamIds, SearchRepository } from "../search"
import { computeAgentAccessSpec, memoAudienceForSpec } from "../agents"
import { setAuditSubjects } from "../access-log"
import { StreamRepository } from "../streams"

const memoSearchSchema = z.object({
  query: z.string().optional().default(""),
  anchorStreamId: z.string().optional(),
  in: z.array(z.string()).optional(),
  memoType: z.array(z.enum(MEMO_TYPES)).optional(),
  knowledgeType: z.array(z.enum(KNOWLEDGE_TYPES)).optional(),
  tags: z.array(z.string()).optional(),
  status: z.array(z.enum(MEMO_STATUSES)).optional(),
  scope: z.enum(MEMO_SCOPES).optional(),
  before: z.string().datetime().optional(),
  after: z.string().datetime().optional(),
  ownerUserId: z.string().min(1).optional(),
  exact: z.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})

const memoUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(MEMO_TITLE_MAX_CHARS).optional(),
    abstract: z.string().trim().min(1).max(MEMO_ABSTRACT_MAX_CHARS).optional(),
    keyPoints: z.array(z.string().trim().min(1)).max(MEMO_KEY_POINTS_MAX).optional(),
    tags: z.array(z.string().trim().min(1)).max(MEMO_TAGS_MAX).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: "At least one field must be provided" })

function viewerPermissions(accessibleStreamIds: string[], userId: string): MemoExplorerPermissions {
  return { accessibleStreamIds, userId, audiences: [{ kind: "users", userIds: [userId] }] }
}

/**
 * Resolve which streams and audiences a memo search may read from.
 *
 * `anchorStreamId` is not a "memos in this stream" filter — it is the access
 * anchor: the stream the search is being run from. The memory explorer has no
 * anchor and browses everything the user can access. The inline `/memos` picker
 * anchors to the stream being composed in, and must be scoped exactly like an
 * agent invoked there (`computeAgentAccessSpec`): a channel sees what every reader
 * of it can read, a DM what both parties can. Without this, a memo from an unrelated private stream could be surfaced —
 * and embedded as a reference — into a stream it does not belong to, leaking it
 * (or a link to it) to that stream's audience.
 *
 * The anchor may be a thread or its root; callers pass whichever stream they are
 * in and `computeAgentAccessSpec` resolves the root, so access is always decided
 * from the root stream's type/visibility.
 */
async function resolveMemoSearchScope(
  pool: Pool,
  workspaceId: string,
  userId: string,
  anchorStreamId: string | undefined
): Promise<MemoExplorerPermissions> {
  const userAccessibleStreamIds = await resolveUserAccessibleStreamIds(pool, workspaceId, userId, {
    archiveStatus: ["active", "archived"],
  })

  if (!anchorStreamId) {
    return viewerPermissions(userAccessibleStreamIds, userId)
  }

  const anchorStream = await StreamRepository.findById(pool, workspaceId, anchorStreamId)
  if (!anchorStream) {
    throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
  }

  const accessSpec = await computeAgentAccessSpec(pool, { stream: anchorStream, invokingUserId: userId })
  const scopedStreamIds = await SearchRepository.getAccessibleStreamsForAgent(pool, accessSpec, workspaceId)

  // The access spec is derived from stream type/visibility, not membership, so
  // intersect with the user's own access: the scoped result can never exceed
  // what the user could already see, even if they anchor to a stream they aren't in.
  const userAccessibleSet = new Set(userAccessibleStreamIds)
  const permissions = viewerPermissions(
    scopedStreamIds.filter((id) => userAccessibleSet.has(id)),
    userId
  )
  return { ...permissions, audiences: [...permissions.audiences, memoAudienceForSpec(accessSpec)] }
}

function normalizeSearchMode(query: string, exact?: boolean): { query: string; exact: boolean } {
  const trimmed = query.trim()
  if (exact) {
    return { query: trimmed, exact: trimmed.length > 0 }
  }

  const isQuoted = trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
  if (!isQuoted) {
    return { query: trimmed, exact: false }
  }

  const unquoted = trimmed.slice(1, -1).trim()
  return { query: unquoted, exact: unquoted.length > 0 }
}

function serializeMemo({
  cardVersion: _cardVersion,
  sourceStreamIds: _sourceStreamIds,
  requiresBrowse: _requiresBrowse,
  sharedRootStreamId: _sharedRootStreamId,
  ...memo
}: Memo) {
  return {
    ...memo,
    createdAt: memo.createdAt.toISOString(),
    updatedAt: memo.updatedAt.toISOString(),
    archivedAt: memo.archivedAt?.toISOString() ?? null,
    dueAt: memo.dueAt?.toISOString() ?? null,
    earliestSourceAt: memo.earliestSourceAt?.toISOString() ?? null,
    latestSourceAt: memo.latestSourceAt?.toISOString() ?? null,
  }
}

export function serializeMemoResult(result: MemoExplorerResult) {
  return {
    memo: serializeMemo(result.memo),
    distance: result.distance,
    sourceStream: result.sourceStream,
    rootStream: result.rootStream,
  }
}

function serializeMemoDetail(detail: MemoExplorerDetail) {
  return {
    ...serializeMemoResult(detail),
    successorMemoId: detail.successorMemoId,
    capturedByPersonaName: detail.capturedByPersonaName,
    sourceMessages: detail.sourceMessages.map((message) => ({
      ...message,
      createdAt: message.createdAt.toISOString(),
    })),
  }
}

interface Dependencies {
  pool: Pool
  memoExplorerService: MemoExplorerService
}

export function createMemoHandlers({ pool, memoExplorerService }: Dependencies) {
  return {
    async search(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const result = memoSearchSchema.safeParse(req.body)
      if (!result.success) {
        throw new HttpError("Invalid search request", { status: 400, code: "VALIDATION_ERROR" })
      }

      const {
        query,
        exact,
        anchorStreamId,
        in: inStreams,
        memoType,
        knowledgeType,
        tags,
        status,
        scope,
        before,
        after,
        ownerUserId,
        limit,
      } = result.data
      const normalized = normalizeSearchMode(query, exact)

      const permissions = await resolveMemoSearchScope(pool, workspaceId, userId, anchorStreamId)

      const results = await memoExplorerService.search({
        workspaceId,
        permissions,
        query: normalized.query,
        exact: normalized.exact,
        filters: {
          streamIds: inStreams,
          memoTypes: memoType,
          knowledgeTypes: knowledgeType,
          tags,
          statuses: status,
          scope,
          before: before ? new Date(before) : undefined,
          after: after ? new Date(after) : undefined,
          ownerUserId,
        },
        limit,
      })

      setAuditSubjects(
        res,
        results.map((r) => ({ type: "memo", id: r.memo.id }))
      )

      res.json({ results: results.map(serializeMemoResult) })
    },

    async getById(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const memoId = z.string().min(1).parse(req.params.memoId)

      const accessibleStreamIds = await resolveUserAccessibleStreamIds(pool, workspaceId, userId, {
        archiveStatus: ["active", "archived"],
      })

      const memo = await memoExplorerService.getById(
        workspaceId,
        memoId,
        viewerPermissions(accessibleStreamIds, userId)
      )

      if (!memo) {
        throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      }

      setAuditSubjects(res, [{ type: "memo", id: memoId }])
      res.json({ memo: serializeMemoDetail(memo) })
    },

    async update(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const memoId = z.string().min(1).parse(req.params.memoId)

      const parsed = memoUpdateSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid memo update", { status: 400, code: "VALIDATION_ERROR" })
      }

      const accessibleStreamIds = await resolveUserAccessibleStreamIds(pool, workspaceId, userId, {
        archiveStatus: ["active", "archived"],
      })

      const memo = await memoExplorerService.update(
        workspaceId,
        memoId,
        viewerPermissions(accessibleStreamIds, userId),
        parsed.data
      )
      if (!memo) {
        throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      }

      res.json({ memo: serializeMemoDetail(memo) })
    },

    async archive(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const memoId = z.string().min(1).parse(req.params.memoId)

      const accessibleStreamIds = await resolveUserAccessibleStreamIds(pool, workspaceId, userId, {
        archiveStatus: ["active", "archived"],
      })

      const memo = await memoExplorerService.archive(
        workspaceId,
        memoId,
        viewerPermissions(accessibleStreamIds, userId)
      )
      if (!memo) {
        throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      }

      res.json({ memo: serializeMemoDetail(memo) })
    },

    async unarchive(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const memoId = z.string().min(1).parse(req.params.memoId)

      const accessibleStreamIds = await resolveUserAccessibleStreamIds(pool, workspaceId, userId, {
        archiveStatus: ["active", "archived"],
      })

      const memo = await memoExplorerService.unarchive(
        workspaceId,
        memoId,
        viewerPermissions(accessibleStreamIds, userId)
      )
      if (!memo) {
        throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      }

      res.json({ memo: serializeMemoDetail(memo) })
    },

    async delete(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const memoId = z.string().min(1).parse(req.params.memoId)

      const accessibleStreamIds = await resolveUserAccessibleStreamIds(pool, workspaceId, userId, {
        archiveStatus: ["active", "archived"],
      })

      const outcome = await memoExplorerService.delete(
        workspaceId,
        memoId,
        viewerPermissions(accessibleStreamIds, userId)
      )
      if (outcome === "not_found") {
        throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      }
      // Deleting shared knowledge is archive's job — only a private-tier memo is
      // the caller's to remove outright (roadmap 6.4).
      if (outcome === "forbidden") {
        throw new HttpError("Only your private-tier memos can be deleted; archive shared memos instead", {
          status: 403,
          code: "FORBIDDEN",
        })
      }

      res.json({ ok: true })
    },
  }
}
