import { forwardRef, type ReactNode } from "react"
import { useParams } from "react-router-dom"
import type { Placement } from "@floating-ui/react"
import { FilePlus, LoaderCircle } from "@/components/icons"
import { StreamTypes } from "@threahq/types"
import { streamLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { cn } from "@/lib/utils"
import { indexStreams, useWorkspaceStreams, type CachedStream } from "@/stores/workspace-store"
import { SuggestionList, type SuggestionListRef } from "./suggestion-list"
import { isNewDoc, type DocSuggestionItem, type NewDocItem } from "./use-doc-suggestion"

const DocGlyph = STREAM_ICONS[StreamTypes.DOC]

export type DocSuggestionListRef = SuggestionListRef

type DocListItem = DocSuggestionItem | NewDocItem

interface DocSuggestionListProps {
  items: DocListItem[]
  clientRect: (() => DOMRect | null) | null
  command: (item: DocListItem) => void
  placement?: Placement
  emptyState?: ReactNode
  highlightResetKey?: string
  creatingNewDoc?: boolean
}

function DocSuggestionRow({ item, host }: { item: DocSuggestionItem; host: CachedStream | undefined }) {
  return (
    <>
      <DocGlyph className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 truncate text-[13px] font-medium">
        {streamLabel({ type: StreamTypes.DOC, displayName: item.displayName }, "generic")}
      </span>
      {host && <span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">{streamLabel(host)}</span>}
    </>
  )
}

function NewDocRow({ item, creating }: { item: NewDocItem; creating: boolean }) {
  const Glyph = creating ? LoaderCircle : FilePlus
  return (
    <>
      <Glyph className={cn("h-4 w-4 shrink-0 text-muted-foreground", creating && "animate-spin")} aria-hidden="true" />
      <span className="shrink-0 text-[13px] font-medium">New doc</span>
      {item.title && <span className="min-w-0 truncate text-[13px] text-muted-foreground">{item.title}</span>}
    </>
  )
}

export const DocSuggestionList = forwardRef<DocSuggestionListRef, DocSuggestionListProps>(function DocSuggestionList(
  { items, clientRect, command, placement, emptyState = "No docs found", creatingNewDoc = false, highlightResetKey },
  ref
) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const streamsById = indexStreams(useWorkspaceStreams(workspaceId))
  return (
    <SuggestionList
      ref={ref}
      items={items}
      clientRect={clientRect}
      command={command}
      getKey={(item) => (isNewDoc(item) ? "new-doc" : item.id)}
      ariaLabel="Doc suggestions"
      renderItem={(item) =>
        isNewDoc(item) ? (
          <NewDocRow item={item} creating={creatingNewDoc} />
        ) : (
          <DocSuggestionRow item={item} host={item.parentStreamId ? streamsById.get(item.parentStreamId) : undefined} />
        )
      }
      placement={placement}
      width="w-80"
      emptyState={emptyState}
      highlightResetKey={highlightResetKey}
    />
  )
})
