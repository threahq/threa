import { Extension } from "@tiptap/core"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model"

interface NodeJSON {
  attrs?: Record<string, unknown>
  content?: NodeJSON[]
  [key: string]: unknown
}

interface SliceJSON {
  content?: NodeJSON[]
  [key: string]: unknown
}

const POINTER_NODE_TYPES = new Set(["docEmbed"])

function mapNodes(nodes: NodeJSON[] | undefined, map: (attrs: Record<string, unknown>) => Record<string, unknown>) {
  return nodes?.map((node): NodeJSON => {
    if (typeof node.type === "string" && POINTER_NODE_TYPES.has(node.type)) return node
    const next: NodeJSON = { ...node }
    if (node.attrs && "blockId" in node.attrs) next.attrs = map(node.attrs)
    if (node.content) next.content = mapNodes(node.content, map)
    return next
  })
}

function withoutBlockIds(slice: SliceJSON): string {
  return JSON.stringify({ ...slice, content: mapNodes(slice.content, ({ blockId: _blockId, ...attrs }) => attrs) })
}

function blockIdsIn(doc: ProseMirrorNode): Set<string> {
  const ids = new Set<string>()
  doc.descendants((node) => {
    if (!POINTER_NODE_TYPES.has(node.type.name) && typeof node.attrs.blockId === "string") ids.add(node.attrs.blockId)
  })
  return ids
}

export const BlockIdClipboard = Extension.create({
  name: "blockIdClipboard",

  addProseMirrorPlugins() {
    let copied: { json: SliceJSON; key: string } | null = null
    return [
      new Plugin({
        key: new PluginKey("blockIdClipboard"),
        props: {
          transformCopied: (slice) => {
            const json = (slice.toJSON() ?? {}) as SliceJSON
            copied = { json, key: withoutBlockIds(json) }
            return slice
          },
          transformPasted: (slice, view, plain) => {
            if (view.dragging?.move && view.dragging.slice === slice) return slice
            if (plain || !copied || withoutBlockIds((slice.toJSON() ?? {}) as SliceJSON) !== copied.key) return slice
            const held = blockIdsIn(view.state.doc)
            const restored = {
              ...copied.json,
              content: mapNodes(copied.json.content, (attrs) =>
                typeof attrs.blockId === "string" && held.has(attrs.blockId) ? { ...attrs, blockId: null } : attrs
              ),
            }
            return Slice.fromJSON(view.state.schema, restored)
          },
        },
      }),
    ]
  },
})
