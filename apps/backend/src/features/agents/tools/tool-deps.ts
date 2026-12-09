import type { MemoAudience, MemoExplorerService, SearchService } from "@threahq/memory"
import type { Pool } from "pg"
import type { AgentSettablePreferences, KnowledgeType, MemoScope, UserPreferences } from "@threahq/types"
import type { AttachmentService } from "../../attachments"
import type { DocAgentService } from "../../docs"
import type { PeopleViewer } from "../../workspaces"
import type { StorageProvider } from "../../../lib/storage/s3-client"
import type { StartSubagentOutcome, ReportBackOutcome } from "../../subagents"
import type { SandboxFile, SandboxRunResult } from "../../sandboxes"

export interface WorkspaceToolDeps {
  db: Pool
  workspaceId: string
  accessibleStreamIds: string[]
  invokingUserId: string
  memoViewerUserId: string | undefined
  memoAudience: MemoAudience
  peopleViewer: PeopleViewer
  searchService: SearchService
  storage: StorageProvider
  attachmentService: AttachmentService
  memoExplorer: MemoExplorerService
}

export interface ReactionToolDeps {
  addReaction: (params: { streamId: string; messageId: string; emoji: string }) => Promise<{ id: string } | null>
  removeReaction: (params: { streamId: string; messageId: string; emoji: string }) => Promise<{ id: string } | null>
}

export type ScheduleFollowUpToolResult =
  | { ok: true; followUpId: string; scheduledFor: Date; pendingCount: number; limit: number }
  | { ok: false; reason: "cap_reached"; pendingCount: number; limit: number }

export interface FollowUpSummary {
  followUpId: string
  note: string
  scheduledFor: Date
}

export type CancelFollowUpToolResult = { ok: true; followUpId: string } | { ok: false }

export type UpdateFollowUpToolResult =
  | { ok: true; followUpId: string; note: string; scheduledFor: Date }
  | { ok: false; reason: "not_found" | "not_pending" }

export interface ScheduleFollowUpToolDeps {
  scheduleFollowUp: (params: { note: string; scheduledFor: Date }) => Promise<ScheduleFollowUpToolResult>
}
export interface ListFollowUpsToolDeps {
  listFollowUps: () => Promise<FollowUpSummary[]>
}
export interface CancelFollowUpToolDeps {
  cancelFollowUp: (params: { followUpId: string }) => Promise<CancelFollowUpToolResult>
}
export interface UpdateFollowUpToolDeps {
  updateFollowUp: (params: {
    followUpId: string
    note?: string
    scheduledFor?: Date
  }) => Promise<UpdateFollowUpToolResult>
}
export interface FollowUpToolDeps
  extends ScheduleFollowUpToolDeps, ListFollowUpsToolDeps, CancelFollowUpToolDeps, UpdateFollowUpToolDeps {}

export type UpdateStreamBriefToolResult =
  | { ok: true; version: number }
  | { ok: false; reason: "version_conflict"; currentContent: string | null; currentVersion: number }

export interface UpdateStreamBriefToolDeps {
  updateBrief: (params: {
    content: string
    reason: string
    expectedVersion: number
  }) => Promise<UpdateStreamBriefToolResult>
}

export type DocToolDeps = ReturnType<DocAgentService["forTurn"]>

export interface RunCommandToolDeps {
  threaApi: boolean
  internet: () => Promise<boolean>
  run: (params: {
    internet: boolean
    readableStreamIds: string[]
    command: string
    files: SandboxFile[]
    contentStreamIds: string[]
    timeoutSec: number
    signal?: AbortSignal
  }) => Promise<SandboxRunResult>
}

export interface UpdateUserSettingsToolDeps {
  updateSettings: (patch: AgentSettablePreferences) => Promise<{ before: UserPreferences; after: UserPreferences }>
}

export type DelegateTaskToolResult =
  | { ok: true; delegationId: string; droppedRefs: Array<{ ref: string; reason: string }> }
  | { ok: false; error: string }

export interface DelegateTaskToolDeps {
  delegateTask: (params: { title: string; brief: string; contextRefs: string[] }) => Promise<DelegateTaskToolResult>
}

export type StartSubagentToolResult = StartSubagentOutcome | { ok: false; reason: "failed" }

export interface StartSubagentToolDeps {
  allowedModels: string[]
  delegateToModel: (params: { model: string; title: string; brief: string }) => Promise<StartSubagentToolResult>
}

export type ReportBackToolResult = ReportBackOutcome | { ok: false; reason: "failed" }

export interface ReportBackToolDeps {
  reportBack: (params: { summary: string }) => Promise<ReportBackToolResult>
}

export type SaveMemoToolResult =
  | { ok: true; memoId: string; title: string; deduped: boolean; scope: MemoScope }
  | { ok: false }

export interface SaveMemoToolDeps {
  saveMemo: (params: {
    title: string
    abstract: string
    keyPoints: string[]
    tags: string[]
    knowledgeType: KnowledgeType
    sourceMessageIds: string[]
    scope?: MemoScope
  }) => Promise<SaveMemoToolResult>
}
