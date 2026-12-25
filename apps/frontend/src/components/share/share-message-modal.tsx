import { useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { StreamTypes, type StreamType } from "@threahq/types"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { EDGE_FADE_CLASS, useEdgeFade } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { StreamSortToggle } from "@/components/composer/stream-sort-toggle"
import { streamLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { useStoredStreamSortMode } from "@/lib/stream-sort"
import { useStreamPickerGroups } from "@/hooks/use-stream-picker-groups"
import { queueShareHandoff, queuePlaintextShareHandoff } from "@/stores/composer-handoff-store"
import { navigateAfterShareHandoff } from "@/lib/share-navigation"
import { usePanel } from "@/contexts"
import {
  ResponsiveAlertDialog,
  ResponsiveAlertDialogAction,
  ResponsiveAlertDialogCancel,
  ResponsiveAlertDialogContent,
  ResponsiveAlertDialogDescription,
  ResponsiveAlertDialogFooter,
  ResponsiveAlertDialogHeader,
  ResponsiveAlertDialogTitle,
} from "@/components/ui/responsive-alert-dialog"
import type { SharedMessageAttrs } from "@/components/editor/shared-message-extension"
import { Surface } from "@/components/ui/surface"

const TARGET_GROUPS: { id: "channel" | "dm" | "scratchpad"; heading: string; type: StreamType }[] = [
  { id: "channel", heading: "Channels", type: StreamTypes.CHANNEL },
  { id: "dm", heading: "Direct messages", type: StreamTypes.DM },
  { id: "scratchpad", heading: "Your scratchpads", type: StreamTypes.SCRATCHPAD },
]

interface ShareMessageModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  attrs: SharedMessageAttrs
  previewMarkdown?: string | null
  sourcePlaintext?: string | null
}

export function ShareMessageModal({
  open,
  onOpenChange,
  workspaceId,
  attrs,
  previewMarkdown,
  sourcePlaintext,
}: ShareMessageModalProps) {
  const [search, setSearch] = useState("")
  const listFadeRef = useEdgeFade<HTMLDivElement>(true)
  const [confirmTargetId, setConfirmTargetId] = useState<string | null>(null)
  const isE2eSource = typeof sourcePlaintext === "string"
  const [sortMode, setSortMode] = useStoredStreamSortMode()
  const navigate = useNavigate()
  const location = useLocation()
  const panel = usePanel()

  const streamsByGroup = useStreamPickerGroups(workspaceId, { search, sortMode })

  const handleOpenChange = (next: boolean) => {
    if (!next) setSearch("")
    onOpenChange(next)
  }

  const goToTarget = (targetStreamId: string) => {
    handleOpenChange(false)
    navigateAfterShareHandoff({ workspaceId, targetStreamId, location, navigate, panel })
  }

  const handleSelect = (targetStreamId: string) => {
    if (isE2eSource) {
      setConfirmTargetId(targetStreamId)
      return
    }
    queueShareHandoff(workspaceId, targetStreamId, attrs)
    goToTarget(targetStreamId)
  }

  const handleConfirmShare = () => {
    if (confirmTargetId === null || !isE2eSource) return
    queuePlaintextShareHandoff(workspaceId, confirmTargetId, sourcePlaintext!, attrs)
    const target = confirmTargetId
    setConfirmTargetId(null)
    goToTarget(target)
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={handleOpenChange}>
      <ResponsiveDialogContent
        className="overflow-hidden p-0"
        desktopClassName="sm:max-w-lg"
        drawerClassName="flex flex-col"
      >
        <ResponsiveDialogHeader className="px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <ResponsiveDialogTitle className="text-base">Share message</ResponsiveDialogTitle>
              <ResponsiveDialogDescription>
                Pick a stream to insert this share into the composer.
              </ResponsiveDialogDescription>
            </div>
            <StreamSortToggle value={sortMode} onChange={setSortMode} />
          </div>
        </ResponsiveDialogHeader>
        {previewMarkdown && (
          <div className="px-4 py-3">
            <Surface kind="sunken" className="max-h-24 overflow-hidden px-3 py-2">
              <MarkdownContent content={previewMarkdown} className="text-sm leading-relaxed" />
            </Surface>
          </div>
        )}
        <Command shouldFilter={false} className="rounded-none">
          <CommandInput placeholder="Search streams…" value={search} onValueChange={setSearch} className="border-b" />
          <CommandList ref={listFadeRef} className={cn("max-h-[60vh]", EDGE_FADE_CLASS)}>
            <CommandEmpty>No matching streams.</CommandEmpty>
            {TARGET_GROUPS.map((group) => {
              const list = streamsByGroup.get(group.type)
              if (!list || list.length === 0) return null
              return (
                <CommandGroup key={group.id} heading={group.heading}>
                  {list.map(({ stream }) => {
                    const Icon = STREAM_ICONS[stream.type]
                    const label = streamLabel(stream)
                    return (
                      <CommandItem key={stream.id} value={stream.id} onSelect={() => handleSelect(stream.id)}>
                        <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                        <span>{label}</span>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )
            })}
          </CommandList>
        </Command>
      </ResponsiveDialogContent>

      <ResponsiveAlertDialog
        open={confirmTargetId !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmTargetId(null)
        }}
      >
        <ResponsiveAlertDialogContent>
          <ResponsiveAlertDialogHeader>
            <ResponsiveAlertDialogTitle>Share this encrypted message?</ResponsiveAlertDialogTitle>
            <ResponsiveAlertDialogDescription>
              This message is end-to-end encrypted. Sharing it will decrypt it and post the contents as a normal message
              — everyone in the destination will be able to read it, and it won’t be end-to-end encrypted anymore.
            </ResponsiveAlertDialogDescription>
          </ResponsiveAlertDialogHeader>
          <ResponsiveAlertDialogFooter>
            <ResponsiveAlertDialogCancel onClick={() => setConfirmTargetId(null)}>Cancel</ResponsiveAlertDialogCancel>
            <ResponsiveAlertDialogAction onClick={handleConfirmShare}>Share &amp; decrypt</ResponsiveAlertDialogAction>
          </ResponsiveAlertDialogFooter>
        </ResponsiveAlertDialogContent>
      </ResponsiveAlertDialog>
    </ResponsiveDialog>
  )
}
