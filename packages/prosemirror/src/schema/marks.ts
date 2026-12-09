import type { Attributes } from "@tiptap/core"
import { Code } from "@tiptap/extension-code"
import Link from "@tiptap/extension-link"

export const ThreaCode = Code.extend({
  excludes: "",
})

export const ThreaLink = Link.extend({
  exitable: false,

  inclusive() {
    return false
  },

  addAttributes() {
    const parent: Attributes = this.parent?.() ?? {}
    return { ...parent, href: { ...parent.href, validate: "string|null" } }
  },
})
