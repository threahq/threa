import { memo, useMemo } from "react"
import type { MemoEmbedSummary } from "@threahq/types"
import { extractMemoRefs, type JSONContent } from "@threahq/prosemirror"
import { MemoEmbedBlock } from "@/lib/markdown/memo-embed-block"

export const MemoPreviewList = memo(function MemoPreviewList({
  contentJson,
  memoEmbeds,
}: {
  contentJson: JSONContent
  memoEmbeds?: MemoEmbedSummary[]
}) {
  const refs = useMemo(() => extractMemoRefs(contentJson), [contentJson])
  const summaries = useMemo(() => new Map((memoEmbeds ?? []).map((s) => [s.memoId, s])), [memoEmbeds])

  if (refs.length === 0) return null

  return (
    <div className="mt-2 flex flex-col gap-2">
      {refs.map((ref) => (
        <MemoEmbedBlock
          key={ref.memoId}
          memoId={ref.memoId}
          title={ref.title}
          summary={summaries.get(ref.memoId) ?? null}
        />
      ))}
    </div>
  )
})
