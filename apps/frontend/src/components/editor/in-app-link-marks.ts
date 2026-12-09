import type { JSONContent } from "@threahq/types"
import { classifyDraftLink, type DraftLinkRef } from "@/lib/in-app-links"

function inAppLinkRef(
  node: JSONContent,
  origin: string | null
): Extract<DraftLinkRef, { kind: "stream" | "message" }> | null {
  const href = node.marks?.find((m) => m.type === "link")?.attrs?.href
  if (typeof href !== "string") return null
  const ref = classifyDraftLink(href, origin)
  return ref && (ref.kind === "stream" || ref.kind === "message") ? ref : null
}

function hasNonLinkMarks(node: JSONContent): boolean {
  return (node.marks ?? []).some((m) => m.type !== "link")
}

function inlineText(node: JSONContent): string {
  if (typeof node.text === "string") return node.text
  if (node.type === "channelLink" && typeof node.attrs?.slug === "string") return `#${node.attrs.slug}`
  if (node.type === "mention" && typeof node.attrs?.slug === "string") return `@${node.attrs.slug}`
  return ""
}

export function inAppLinkMarksToNodes(node: JSONContent, origin: string | null = currentOrigin()): JSONContent {
  if (!Array.isArray(node.content)) return node

  const children = node.content
  const out: JSONContent[] = []
  let i = 0
  while (i < children.length) {
    const ref = inAppLinkRef(children[i], origin)
    if (ref) {
      let j = i + 1
      let styled = hasNonLinkMarks(children[i])
      let name = inlineText(children[i])
      while (j < children.length) {
        const next = inAppLinkRef(children[j], origin)
        if (!next || next.url !== ref.url) break
        styled ||= hasNonLinkMarks(children[j])
        name += inlineText(children[j])
        j++
      }
      if (styled) {
        for (; i < j; i++) out.push(inAppLinkMarksToNodes(children[i], origin))
        continue
      }
      out.push({
        type: "inAppLink",
        attrs: {
          url: ref.url,
          streamId: ref.streamId,
          messageId: ref.kind === "message" ? ref.messageId : null,
          name,
        },
      })
      i = j
    } else {
      out.push(inAppLinkMarksToNodes(children[i], origin))
      i++
    }
  }

  return { ...node, content: out }
}

function currentOrigin(): string | null {
  return typeof window === "undefined" ? null : window.location.origin
}
