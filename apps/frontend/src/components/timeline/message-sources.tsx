import type { SealedSourceItem } from "@threahq/crypto"
import { ChevronRight, FileText } from "@/components/icons"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { RULED_ROWS } from "@/components/ui/ruled-rows"
import { cn } from "@/lib/utils"

export function MessageSourceList({ sources }: { sources: SealedSourceItem[] }) {
  if (sources.length === 0) return null
  return (
    <Collapsible className="mt-2">
      <CollapsibleTrigger className="flex items-center gap-1.5 py-1 text-left group text-xs text-muted-foreground hover:text-foreground">
        <FileText className="w-3.5 h-3.5" />
        <span className="font-medium">Sources</span>
        <span className="tabular-nums text-[11px] font-semibold">{sources.length}</span>
        <ChevronRight className="w-3.5 h-3.5 transition-transform group-data-[state=open]:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={cn("mt-1 text-xs", RULED_ROWS)}>
          {sources.map((source, i) => (
            <div key={i} className="py-1.5">
              <div className="font-semibold text-xs">
                <a href={source.url} target="_blank" rel="noopener noreferrer" className="ink-link">
                  {source.title}
                </a>
              </div>
              <div className="text-[11px] text-muted-foreground">{sourceDomain(source.url)}</div>
              {source.snippet && (
                <div className="text-muted-foreground text-[11px] leading-snug line-clamp-2">{source.snippet}</div>
              )}
            </div>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function sourceDomain(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ""
  }
}
