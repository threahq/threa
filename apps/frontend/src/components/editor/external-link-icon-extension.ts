import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { linkFaviconUrl } from "@/api"
import { describeExternalLink } from "@/lib/external-links"
import { resolveInternalAppPath } from "@/lib/internal-url"
import { isLinkFaviconLoaded, requestLinkFavicon, subscribeLinkFavicons } from "@/lib/link-favicons"

export interface ExternalLinkIconDecorationOptions {
  workspaceId: string | null
}

interface IconState {
  decorations: DecorationSet
  awaitedFavicons: ReadonlySet<string>
}

const pluginKey = new PluginKey<IconState>("externalLinkIconDecoration")

function linkHref(node: ProseMirrorNode): string | null {
  const href = node.marks.find((mark) => mark.type.name === "link")?.attrs.href
  return typeof href === "string" ? href : null
}

export const ExternalLinkIconDecoration = Extension.create<ExternalLinkIconDecorationOptions>({
  name: "externalLinkIconDecoration",

  addOptions() {
    return { workspaceId: null }
  },

  addProseMirrorPlugins() {
    const { workspaceId } = this.options
    let redrawFrame: number | null = null

    const build = (doc: ProseMirrorNode): IconState => {
      const decorations: Decoration[] = []
      const awaitedFavicons = new Set<string>()

      const iconAttrs = (href: string): Record<string, string> | null => {
        const link = describeExternalLink(href)
        if (!link || resolveInternalAppPath(href)) return null
        if (link.provider) return { class: `editor-link-icon external-link-icon-${link.provider}` }

        const src = workspaceId ? linkFaviconUrl(workspaceId, link.faviconHost) : null
        if (src && isLinkFaviconLoaded(src)) {
          return { class: "editor-link-icon", style: `--external-link-glyph: url("${src}")` }
        }
        if (src) awaitedFavicons.add(src)
        return { class: "editor-link-icon external-link-icon-globe" }
      }

      doc.descendants((node, pos) => {
        if (!node.isTextblock) return true
        let previousHref: string | null = null
        node.forEach((child, offset) => {
          const href = linkHref(child)
          const attrs = href && href !== previousHref ? iconAttrs(href) : null
          const from = pos + 1 + offset
          if (attrs) decorations.push(Decoration.inline(from, from + child.nodeSize, attrs))
          previousHref = href
        })
        return false
      })
      return { decorations: DecorationSet.create(doc, decorations), awaitedFavicons }
    }

    const redrawSoon = (view: EditorView) => {
      redrawFrame ??= requestAnimationFrame(() => {
        redrawFrame = null
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(pluginKey, true))
      })
    }

    const requestAwaitedFavicons = (view: EditorView) => {
      pluginKey.getState(view.state)?.awaitedFavicons.forEach(requestLinkFavicon)
    }

    return [
      new Plugin({
        key: pluginKey,
        state: {
          init: (_, state) => build(state.doc),
          apply: (tr, icons) => (tr.docChanged || tr.getMeta(pluginKey) ? build(tr.doc) : icons),
        },
        props: {
          decorations: (state) => pluginKey.getState(state)?.decorations,
        },
        view: (view) => {
          requestAwaitedFavicons(view)
          const unsubscribe = subscribeLinkFavicons(() => {
            const awaited = pluginKey.getState(view.state)?.awaitedFavicons
            if (awaited && [...awaited].some(isLinkFaviconLoaded)) redrawSoon(view)
          })
          return {
            update: requestAwaitedFavicons,
            destroy: () => {
              unsubscribe()
              if (redrawFrame !== null) cancelAnimationFrame(redrawFrame)
            },
          }
        },
      }),
    ]
  },
})
