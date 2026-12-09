import { PluginKey } from "@tiptap/pm/state"
import { SlashCommandNode } from "@threahq/prosemirror/schema"
import { commandChipStyle } from "@/lib/markdown/chip-styles"
import { createTriggerExtension, type TriggerExtensionOptions } from "./create-trigger-extension"
import type { CommandItem } from "./types"

export const CommandPluginKey = new PluginKey("slashCommand")

export const commandNodeTextSize = "text-sm"

export const MEMO_SEARCH_SLASH_ACTION = "memo-search"

export const DOC_SEARCH_SLASH_ACTION = "doc-search"

export const DOC_CREATE_SLASH_ACTION = "doc-create"

const HANDOFF_TRIGGERS: Record<string, string> = {
  [MEMO_SEARCH_SLASH_ACTION]: "/memos ",
  [DOC_SEARCH_SLASH_ACTION]: "/docs ",
  [DOC_CREATE_SLASH_ACTION]: "/doc ",
}

export const GIPHY_SLASH_ACTION = "giphy"

export const SNIPPET_SLASH_ACTION = "snippet"

export const ATTACHMENT_SLASH_ACTION = "attachment"

export interface CommandNodeAttrs {
  name: string
  clientActionId: string | null
}

export type CommandOptions = TriggerExtensionOptions<CommandItem>

export const CommandExtension = createTriggerExtension<CommandItem, CommandNodeAttrs>({
  node: SlashCommandNode,
  pluginKey: CommandPluginKey,
  char: "/",
  startOfLine: false,
  getClassName: () => `${commandChipStyle} ${commandNodeTextSize}`,
  mapPropsToAttrs: (c) => ({
    name: c.name,
    clientActionId: c.clientActionId ?? null,
  }),
  onSelectItem: ({ editor, range, item }) => {
    const handoff = item.clientActionId ? HANDOFF_TRIGGERS[item.clientActionId] : undefined
    if (handoff) {
      editor.chain().focus().deleteRange(range).insertContent(handoff).run()
      return true
    }
    if (
      item.clientActionId === GIPHY_SLASH_ACTION ||
      item.clientActionId === SNIPPET_SLASH_ACTION ||
      item.clientActionId === ATTACHMENT_SLASH_ACTION
    ) {
      editor.chain().focus().deleteRange(range).run()
      return true
    }
    return false
  },
})
