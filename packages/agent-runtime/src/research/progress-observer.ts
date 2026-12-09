import type { SourceItem, TraceSource } from "@threahq/types"
import type { AgentEvent } from "../runtime/agent-events"
import type { AgentObserver } from "../runtime/agent-observer"
import { normalizeSourceType, readStringField } from "./research-support"

export class ResearchProgressObserver implements AgentObserver {
  private readonly collectedSources: SourceItem[] = []
  private readonly seenSourceKeys = new Set<string>()

  constructor(private readonly onSubstep: (text: string) => void) {}

  get sources(): SourceItem[] {
    return this.collectedSources
  }

  async handle(event: AgentEvent): Promise<void> {
    switch (event.type) {
      case "tool:start":
        this.emit(describeToolStart(event.toolName, event.input))
        break
      case "tool:progress":
        if (event.substep.trim()) this.emit(event.substep)
        break
      case "tool:complete":
        this.collect(event.trace.sources)
        break
      default:
        break
    }
  }

  private emit(text: string): void {
    try {
      this.onSubstep(text)
    } catch {}
  }

  private collect(traceSources?: TraceSource[]): void {
    if (!traceSources) return
    for (const source of traceSources) {
      if (!source.url || !source.title) continue
      const key = `${source.url}|${source.title}`
      if (this.seenSourceKeys.has(key)) continue
      this.seenSourceKeys.add(key)
      this.collectedSources.push({
        type: normalizeSourceType(source.type),
        title: source.title,
        url: source.url,
        snippet: source.snippet,
      })
    }
  }
}

function describeToolStart(toolName: string, input: unknown): string {
  const query = readStringField(input, "query")
  const url = readStringField(input, "url")

  if (toolName === "web_search") return query ? `Searching the web: "${query}"` : "Searching the web…"
  if (toolName === "read_url") return url ? `Reading ${url}` : "Reading a page…"
  if (toolName.startsWith("github_")) return "Checking GitHub…"
  if (toolName.startsWith("linear_")) return "Checking Linear…"
  if (
    toolName === "search_messages" ||
    toolName === "search_streams" ||
    toolName === "search_users" ||
    toolName === "get_stream_messages" ||
    toolName === "search_attachments" ||
    toolName === "describe_memo"
  ) {
    return query ? `Searching the workspace: "${query}"` : "Searching the workspace…"
  }
  return "Researching…"
}
