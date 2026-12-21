import { forwardRef } from "react"
import type { Placement } from "@floating-ui/react"
import { SuggestionList, type SuggestionListRef } from "./suggestion-list"
import type { ChannelItem } from "./types"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { MetaLine } from "@/components/ui/meta-line"

export type ChannelListRef = SuggestionListRef

interface ChannelListProps {
  items: ChannelItem[]
  clientRect: (() => DOMRect | null) | null
  command: (item: ChannelItem) => void
  placement?: Placement
  deferSelection?: boolean
}

function ChannelItemContent({ item }: { item: ChannelItem }) {
  const Icon = STREAM_ICONS[item.type]
  return (
    <>
      <Icon className="h-4 w-4 text-green-600 dark:text-green-400" />
      <div className="flex flex-1 flex-col items-start">
        <span className="font-medium">{item.name ?? item.slug}</span>
        <MetaLine
          className="text-xs text-muted-foreground"
          parts={[`#${item.slug}`, item.memberCount !== undefined && `${item.memberCount} members`]}
        />
      </div>
    </>
  )
}

export const ChannelList = forwardRef<ChannelListRef, ChannelListProps>(function ChannelList(
  { items, clientRect, command, placement, deferSelection },
  ref
) {
  return (
    <SuggestionList
      ref={ref}
      items={items}
      clientRect={clientRect}
      command={command}
      getKey={(item) => item.id}
      ariaLabel="Stream suggestions"
      renderItem={(item) => <ChannelItemContent item={item} />}
      placement={placement}
      deferSelection={deferSelection}
    />
  )
})
