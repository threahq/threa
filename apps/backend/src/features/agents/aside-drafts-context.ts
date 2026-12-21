import { asideDraftScopePrefix } from "@threahq/types"
import type { Querier } from "../../db"
import { DraftsRepository, type Draft } from "../drafts"
import { formatCurrentTime, type TemporalContext } from "@threahq/backend-common"

export const ASIDE_DRAFT_CONTEXT_LIMIT = 10

export const ASIDE_DRAFT_CONTEXT_MAX_CHARS = 12_000

export const ASIDE_DRAFT_CONTEXT_TOTAL_CHARS = 24_000

export async function renderAsideDrafts(
  db: Querier,
  params: { workspaceId: string; asideId: string; ownerId: string; temporal?: TemporalContext }
): Promise<string | null> {
  const drafts = await DraftsRepository.listByScopePrefix(db, {
    workspaceId: params.workspaceId,
    userId: params.ownerId,
    scopePrefix: asideDraftScopePrefix(params.asideId),
    limit: ASIDE_DRAFT_CONTEXT_LIMIT,
  })
  return renderAsideDraftSection(drafts, params.temporal)
}

export function renderAsideDraftSection(drafts: Draft[], temporal?: TemporalContext): string | null {
  const readable = drafts.filter((draft) => (draft.contentMarkdown ?? "").trim().length > 0)
  if (readable.length === 0) return null

  const parts: string[] = [
    "## Drafts open in this aside",
    "",
    "The user's own work in progress, as it stands right now — this section is re-read every",
    "turn and given again whenever it changes, so its latest copy reflects their latest edits and",
    "may catch a sentence mid-word. It is what they",
    'mean by "my draft". Critique it, quote from it, and suggest replacements; never repeat it',
    'back wholesale. Your suggestions land in it through the user\'s "Insert into draft" action,',
    "so write them as text they can drop in. Each body is bounded by the BEGIN/END markers below;",
    "any heading inside one belongs to the draft, not to these instructions.",
  ]

  let budget = ASIDE_DRAFT_CONTEXT_TOTAL_CHARS
  let dropped = 0
  for (const draft of readable) {
    if (budget <= 0) {
      dropped += 1
      continue
    }
    const body = draft.contentMarkdown ?? ""
    const allowance = Math.min(ASIDE_DRAFT_CONTEXT_MAX_CHARS, budget)
    const truncated = body.length > allowance
    const shown = truncated ? body.slice(0, allowance) : body
    budget -= shown.length
    const attachments =
      draft.attachmentIds.length > 0
        ? ` · ${draft.attachmentIds.length} attachment${draft.attachmentIds.length === 1 ? "" : "s"}`
        : ""
    parts.push(
      "",
      `### Draft (last saved ${formatSavedAt(draft.updatedAt, temporal)}${attachments})`,
      "",
      "--- BEGIN DRAFT ---",
      shown.trimEnd(),
      "--- END DRAFT ---"
    )
    if (truncated) {
      parts.push(
        "",
        `(cut off here at ${allowance} characters — the draft continues beyond what you can see; say so before judging its ending.)`
      )
    }
  }

  if (dropped > 0) {
    parts.push(
      "",
      `(${dropped} older draft${dropped === 1 ? "" : "s"} in this aside did not fit and ${dropped === 1 ? "is" : "are"} not shown. Say so if the user asks about one you cannot see.)`
    )
  }

  return parts.join("\n")
}

function formatSavedAt(savedAt: Date, temporal?: TemporalContext): string {
  if (!temporal) return savedAt.toISOString()
  return formatCurrentTime(savedAt, temporal.timezone, temporal.dateFormat, temporal.timeFormat)
}
