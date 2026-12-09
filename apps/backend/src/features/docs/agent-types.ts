import type { StreamReadOnlyReason } from "@threahq/types"

export interface DocAgentEditRefusal {
  reason: "not_found" | "ambiguous" | "unknown_block"
  editIndex?: number
  scope: { blockId?: string; markdown: string }
}

export type DocAgentRefusalCode =
  | "not_a_member"
  | "read_only"
  | "archived"
  | "host_cannot_host_docs"
  | "e2e_host"
  | "title_empty"
  | "visibility_inherited"
  | "forbidden"

export type DocAgentAccessRefusal =
  | { status: "not_found" }
  | { status: "refused"; code: DocAgentRefusalCode; reason?: StreamReadOnlyReason; detail?: string }

export type DocAgentWriteResult =
  | {
      status: "applied"
      docId: string
      title: string | null
      seq: number
      touchedBlockIds: string[]
      markdown: string
    }
  | { status: "unchanged"; docId: string; title: string | null; seq: number }
  | { status: "edit_refused"; refusal: DocAgentEditRefusal }
  | { status: "invalid" }
  | DocAgentAccessRefusal

export type DocAgentRewriteFailure =
  | Exclude<DocAgentWriteResult, { status: "applied" | "unchanged" }>
  | { status: "error" }

export interface DocAgentDocSummary {
  docId: string
  hostStreamId: string | null
  title: string | null
  seq: number
  createdAt: Date
}

export type DocAgentListResult = { status: "ok"; docs: DocAgentDocSummary[] } | { status: "not_found" }

export type DocAgentReadResult = ({ status: "ok"; markdown: string } & DocAgentDocSummary) | { status: "not_found" }

export type DocAgentTitleResult = { status: "applied"; docId: string; title: string } | DocAgentAccessRefusal

export type DocAgentCreateResult =
  | ({ status: "created"; markdown: string; body?: DocAgentRewriteFailure } & DocAgentDocSummary)
  | DocAgentAccessRefusal

export type DocAgentSectionThreadResult =
  | { status: "ok"; threadId: string }
  | { status: "unknown_block" }
  | DocAgentAccessRefusal
