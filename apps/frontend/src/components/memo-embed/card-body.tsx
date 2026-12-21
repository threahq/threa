import { type ReactNode } from "react"
import { ChannelIcon } from "@/components/icons"
import type { MemoEmbedSummary } from "@threahq/types"
import { RelativeTime } from "@/components/relative-time"
import { getKnowledgeConfig } from "@/lib/memo-display"
import { cn } from "@/lib/utils"

export function MemoEmbedCardBody({
  summary,
  fallbackTitle,
  trailing,
}: {
  summary: MemoEmbedSummary | null
  fallbackTitle: string
  trailing?: ReactNode
}) {
  const config = summary ? getKnowledgeConfig(summary.knowledgeType) : null
  const Icon = config?.icon ?? ChannelIcon

  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <Icon
        className={cn("mt-0.5 h-4 w-4 shrink-0", summary ? "text-primary" : "text-primary/60")}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        {summary && config && (
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
            <span className="font-medium lowercase text-primary/90">{config.label}</span>
            {summary.tags.slice(0, 2).map((tag) => (
              <span key={tag} className="inline-flex min-w-0 items-center gap-0.5 text-muted-foreground/70">
                <ChannelIcon className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate lowercase">{tag}</span>
              </span>
            ))}
          </div>
        )}
        <p className={cn("line-clamp-2 font-medium leading-snug text-foreground", summary && "mt-0.5")}>
          {summary?.title || fallbackTitle || "Memo"}
        </p>
      </div>
      {trailing}
    </div>
  )
}

export function MemoEmbedDate({ summary }: { summary: MemoEmbedSummary | null }) {
  if (!summary) return null
  return (
    <RelativeTime
      date={summary.updatedAt}
      terse
      className="mt-0.5 shrink-0 text-[10px] tabular-nums text-muted-foreground/70"
    />
  )
}
