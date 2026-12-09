import { useMemo } from "react"
import { useParams } from "react-router-dom"
import type { KnowledgeType, MemoType } from "@threahq/types"
import { useMemoDetail } from "./use-memos"

export interface MemoEmbedResolved {
  status: "resolved"
  title: string
  knowledgeType: KnowledgeType
  memoType: MemoType
  tags: string[]
  createdAt: string
  updatedAt: string
}

export interface MemoEmbedMissing {
  status: "missing"
}

export interface MemoEmbedPending {
  status: "pending"
}

export type MemoEmbedSource = MemoEmbedResolved | MemoEmbedMissing | MemoEmbedPending

export function useMemoEmbedSource(memoId: string): MemoEmbedSource {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const { data, isError } = useMemoDetail(workspaceId ?? "", memoId)

  return useMemo<MemoEmbedSource>(() => {
    const memo = data?.memo?.memo
    if (memo) {
      return {
        status: "resolved",
        title: memo.title,
        knowledgeType: memo.knowledgeType,
        memoType: memo.memoType,
        tags: memo.tags,
        createdAt: memo.createdAt,
        updatedAt: memo.updatedAt,
      }
    }
    if (isError) return { status: "missing" }
    return { status: "pending" }
  }, [data, isError])
}
