import { PluginKey } from "@tiptap/pm/state"
import { ChannelLinkNode } from "@threahq/prosemirror/schema"
import { triggerStyles } from "@/lib/markdown/chip-styles"
import { createTriggerExtension, type TriggerExtensionOptions } from "./create-trigger-extension"
import { ChannelLinkView } from "./channel-link-view"
import type { ChannelItem } from "./types"

export const ChannelPluginKey = new PluginKey("channel")

export interface ChannelNodeAttrs {
  id: string
  slug: string
}

export type ChannelOptions = TriggerExtensionOptions<ChannelItem>

export const ChannelExtension = createTriggerExtension<ChannelItem, ChannelNodeAttrs>({
  node: ChannelLinkNode,
  pluginKey: ChannelPluginKey,
  char: "#",
  allowToIncludeChar: true,
  spacedQuery: true,
  getClassName: () => triggerStyles.channel,
  mapPropsToAttrs: (c) => ({
    id: c.id,
    slug: c.slug,
  }),
  nodeView: ChannelLinkView,
})
