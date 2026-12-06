import { escapeXmlAttr } from "@threahq/backend-common"

export interface LinkPreviewContext {
  url: string
  title: string | null
  description: string | null
  siteName: string | null
}

/** Render the textual fields visible on a preview card; image URLs add no semantic context. */
export function renderLinkPreviewContext(previews: LinkPreviewContext[]): string {
  return previews
    .filter((preview) => preview.title || preview.description || preview.siteName)
    .map((preview) => {
      const attrs = [`url="${escapeXmlAttr(preview.url)}"`]
      if (preview.siteName) attrs.push(`site="${escapeXmlAttr(preview.siteName)}"`)
      if (preview.title) attrs.push(`title="${escapeXmlAttr(preview.title)}"`)
      const body = preview.description ? `\n${escapeXml(preview.description)}\n` : ""
      return `<link-preview ${attrs.join(" ")}>${body}</link-preview>`
    })
    .join("\n")
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}
