import { useCallback, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { usePanel } from "@/contexts"
import { useEffectiveArchived } from "@/hooks/use-effective-archived"
import { cn } from "@/lib/utils"
import { indexStreams, useWorkspaceStreamsSelect, type CachedStream } from "@/stores/workspace-store"

const ROW_CLASS =
  "group flex min-h-11 w-full items-center gap-2 px-timeline-gutter py-1.5 text-xs text-muted-foreground sm:min-h-0"
const LINK_CLASS =
  "transition-colors hover:bg-primary/[0.04] focus-visible:bg-primary/[0.04] focus-visible:outline-hidden"

export function useDocRowReadable(workspaceId: string, hostStreamId: string, docName: string | null): boolean {
  const selectHost = useCallback((rows: CachedStream[]) => indexStreams(rows).get(hostStreamId) ?? null, [hostStreamId])
  const host = useWorkspaceStreamsSelect(workspaceId, selectHost)
  const { isArchived } = useEffectiveArchived({ workspaceId, stream: host, fallbackArchived: null })
  return docName !== null || isArchived
}

export function DocEventRow({ docId, readable, children }: { docId: string; readable: boolean; children: ReactNode }) {
  const { getPanelUrl } = usePanel()
  if (!readable) return <div className={ROW_CLASS}>{children}</div>
  return (
    <Link to={getPanelUrl(docId)} data-doc-id={docId} className={cn(ROW_CLASS, LINK_CLASS)}>
      {children}
    </Link>
  )
}
