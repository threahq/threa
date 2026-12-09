import type { LastRenderedSnapshot, RenderableMessage, SummaryInput } from "./types"
import type { DiffResult } from "./diff"
import { renderLinkPreviewContext } from "@threahq/memory"

export interface StableRenderInput {
  preamble: string
  inlineItems?: RenderableMessage[]
  summaryText?: string
  refLabel: string
  focalMessageId?: string | null
  viewport?: { visibleMessageIds: string[]; capturedAt: string } | null
  notice?: string
}

export function renderStable(input: StableRenderInput): string {
  const parts: string[] = [input.preamble.trim(), "", `## Context source: ${input.refLabel}`]

  if (input.notice) {
    parts.push("", input.notice)
  } else if (input.summaryText) {
    parts.push("", "Summary (cached):", input.summaryText.trim())
  } else if (input.inlineItems && input.inlineItems.length > 0) {
    const visible = new Set(input.viewport?.visibleMessageIds ?? [])
    const visibleIdxs = input.inlineItems.flatMap((item, idx) => (visible.has(item.messageId) ? [idx] : []))
    const focalIdx =
      input.focalMessageId != null ? input.inlineItems.findIndex((i) => i.messageId === input.focalMessageId) : -1

    if (input.viewport && visibleIdxs.length > 0) {
      const spanStart = visibleIdxs[0]
      const spanEnd = visibleIdxs[visibleIdxs.length - 1]
      const before = input.inlineItems.slice(0, spanStart)
      const span = input.inlineItems.slice(spanStart, spanEnd + 1)
      const after = input.inlineItems.slice(spanEnd + 1)

      if (before.length > 0) {
        parts.push("", `Messages before what was on screen (${before.length}, chronological):`)
        for (const item of before) parts.push(formatInlineMessage(item))
      }
      parts.push(
        "",
        `On screen when the aside was opened (captured ${input.viewport.capturedAt}; ${visibleIdxs.length} visible, chronological; \`►\` marks a visible message):`
      )
      for (const item of span) parts.push(formatInlineMessage(item, { focal: visible.has(item.messageId) }))
      if (after.length > 0) {
        parts.push("", `Messages after what was on screen (${after.length}, chronological):`)
        for (const item of after) parts.push(formatInlineMessage(item))
      }
    } else if (focalIdx < 0) {
      parts.push("", "Messages (chronological):")
      for (const item of input.inlineItems) {
        parts.push(formatInlineMessage(item))
      }
    } else {
      const before = input.inlineItems.slice(0, focalIdx)
      const focal = input.inlineItems[focalIdx]
      const after = input.inlineItems.slice(focalIdx + 1)

      if (before.length > 0) {
        parts.push("", `Messages before the focused message (${before.length}, chronological):`)
        for (const item of before) parts.push(formatInlineMessage(item))
      }
      parts.push("", "Focused message (the message the user opened this discussion from):")
      parts.push(formatInlineMessage(focal, { focal: true }))
      if (after.length > 0) {
        parts.push("", `Messages after the focused message (${after.length}, chronological):`)
        for (const item of after) parts.push(formatInlineMessage(item))
      }
    }
  } else {
    parts.push("", "(no messages in source thread yet)")
  }

  return parts.join("\n")
}

function formatInlineMessage(item: RenderableMessage, options?: { focal?: boolean }): string {
  const ts = item.createdAt
  const edited = item.editedAt ? ` (edited ${item.editedAt})` : ""
  const bullet = options?.focal ? "►" : "-"
  const attachments =
    item.attachments && item.attachments.length > 0 ? `\n  ${formatAttachments(item.attachments)}` : ""
  const previewContext = renderLinkPreviewContext(item.linkPreviews ?? [])
  const linkPreviews = previewContext ? `\n  ${previewContext.replaceAll("\n", "\n  ")}` : ""
  return `${bullet} [${item.messageId}] ${item.authorName} at ${ts}${edited}:\n  ${item.contentMarkdown.replaceAll("\n", "\n  ")}${attachments}${linkPreviews}`
}

function formatAttachments(attachments: NonNullable<RenderableMessage["attachments"]>): string {
  const parts = attachments.map((a) => `[${a.id}] ${a.filename} (${a.mimeType}, ${a.sizeBytes} bytes)`)
  return `Attachments: ${parts.join("; ")}`
}

export interface DeltaRenderInput {
  diff: DiffResult
  currentByMessageId: Map<string, RenderableMessage>
}

export function renderDelta(input: DeltaRenderInput): string {
  const { diff, currentByMessageId } = input
  if (diff.appends.length === 0 && diff.edits.length === 0 && diff.deletes.length === 0) {
    return ""
  }

  const lines: string[] = ["## Since last turn"]

  if (diff.appends.length > 0) {
    lines.push("", "Appended messages:")
    for (const append of diff.appends) {
      const current = currentByMessageId.get(append.messageId)
      if (!current) continue
      lines.push(formatInlineMessage(current))
    }
  }

  if (diff.edits.length > 0) {
    lines.push("", "Edited messages (treat as authoritative over the main context body):")
    for (const edit of diff.edits) {
      const current = currentByMessageId.get(edit.current.messageId)
      if (!current) continue
      lines.push(
        `- [${edit.current.messageId}] now reads:`,
        `  ${current.contentMarkdown.replaceAll("\n", "\n  ")}`,
        `  (previous fingerprint ${edit.previous.contentFingerprint.slice(0, 12)})`
      )
    }
  }

  if (diff.deletes.length > 0) {
    lines.push("", "Deleted messages:")
    for (const del of diff.deletes) {
      lines.push(`- [${del.messageId}] deleted (previous fingerprint ${del.contentFingerprint.slice(0, 12)})`)
    }
  }

  return lines.join("\n")
}

export function buildSnapshot(inputs: SummaryInput[], tailMessageId: string | null): LastRenderedSnapshot {
  return {
    renderedAt: new Date().toISOString(),
    items: inputs,
    tailMessageId,
  }
}
