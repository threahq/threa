import type { ComponentType, ReactNode } from "react"
import { Archive, BotIcon, MemoryIcon, ChevronRight, Wrench, type LucideIcon } from "@/components/icons"
import { CompanionModes, LabelableResourceTypes, StreamTypes } from "@threahq/types"
import { SidebarActionDrawer, type SidebarActionItem } from "@/components/layout/sidebar/sidebar-actions"
import { useLiveAgentSummary } from "@/components/stream-settings/live-agent-settings"
import { SessionCommandRow } from "@/components/stream-settings/agent-settings-panel"
import {
  AGENT_MODEL_LABEL,
  AGENT_THINKING_LABEL,
  ModelSearchSelect,
} from "@/components/stream-settings/agent-model-select"
import { useSessionCommandPickers } from "@/components/stream-settings/use-session-command-pickers"
import { useStreamSettings } from "@/components/stream-settings/use-stream-settings"
import { SETTING_CHOICE_LABELS, settingDef } from "@/components/settings/settings-registry"
import { InviteActorButton, InviteBotButton } from "@/components/encryption"
import { StreamHeaderEncryptionAction } from "@/components/encryption/stream-encryption-affordance"
import { LabelStack } from "@/components/labels/label-stack"
import { SharedWithBadge } from "@/components/shared-with-badge"
import { RULED_ROWS } from "@/components/ui/ruled-rows"
import { getStreamTypeLabel } from "@/lib/streams"
import type { VirtualStream } from "@/hooks/use-stream-or-draft"

export interface StreamSheetQuickAction {
  id: string
  label: string
  ariaLabel?: string
  icon: ComponentType<{ className?: string }>
  count?: number
  onSelect: () => void
}

interface StreamSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  streamId: string
  stream: VirtualStream
  streamName: string
  viewSwitch?: ReactNode
  quickActions: StreamSheetQuickAction[]
  actions: SidebarActionItem[]
}

export function StreamSheet({
  open,
  onOpenChange,
  workspaceId,
  streamId,
  stream,
  streamName,
  viewSwitch,
  quickActions,
  actions,
}: StreamSheetProps) {
  const isScratchpad = stream.type === StreamTypes.SCRATCHPAD
  const isEncrypted = !!stream.e2eEnabled
  const isArchived = stream.archivedAt != null
  const isDoc = stream.type === StreamTypes.DOC
  const close = () => onOpenChange(false)

  const header = (
    <div className="flex flex-col gap-3 pt-2 pb-3">
      <div className="px-4">
        <p className="break-words text-base font-semibold text-foreground">{streamName}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{getStreamTypeLabel(stream.type)}</span>
          {(stream.type === StreamTypes.CHANNEL || stream.type === StreamTypes.THREAD) && (
            <SharedWithBadge workspaceId={workspaceId} stream={stream} wrap />
          )}
          {isArchived && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              Archived
            </span>
          )}
          <LabelStack workspaceId={workspaceId} resourceType={LabelableResourceTypes.STREAM} resourceId={streamId} />
        </div>
      </div>
      {quickActions.length > 0 && (
        <div className="flex px-2">
          {quickActions.map((action) => (
            <QuickActionButton key={action.id} action={action} onClose={close} />
          ))}
        </div>
      )}
      {isScratchpad && (
        <ScratchpadAgentRows workspaceId={workspaceId} streamId={streamId} stream={stream} onClose={close} />
      )}
      {isScratchpad && isEncrypted && (
        <div className="flex flex-wrap items-center gap-2 px-4 empty:hidden">
          <InviteActorButton workspaceId={workspaceId} stream={stream} kind="enclave" />
          <InviteBotButton workspaceId={workspaceId} stream={stream} />
          <StreamHeaderEncryptionAction workspaceId={workspaceId} encrypted streamId={streamId} />
        </div>
      )}
      {viewSwitch && <div className="px-4">{viewSwitch}</div>}
    </div>
  )

  return (
    <SidebarActionDrawer
      open={open}
      onOpenChange={onOpenChange}
      actions={actions}
      title={isDoc ? "Doc details and actions" : "Stream details and actions"}
      description={isDoc ? "Doc details and actions." : "Stream details, agent settings, and actions."}
      header={header}
    />
  )
}

function QuickActionButton({ action, onClose }: { action: StreamSheetQuickAction; onClose: () => void }) {
  const Icon = action.icon
  return (
    <button
      type="button"
      aria-label={action.ariaLabel ?? action.label}
      onClick={() => {
        onClose()
        action.onSelect()
      }}
      className="flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-control px-1 py-2 text-foreground transition-colors active:bg-muted/80"
    >
      <span className="relative" aria-hidden="true">
        <Icon className="h-5 w-5" />
        {action.count !== undefined && (
          <span className="absolute -right-2.5 -top-1.5 text-[10px] font-medium leading-none tabular-nums text-muted-foreground">
            {action.count}
          </span>
        )}
      </span>
      <span className="max-w-full truncate text-xs" aria-hidden="true">
        {action.label}
      </span>
    </button>
  )
}

function ScratchpadAgentRows({
  workspaceId,
  streamId,
  stream,
  onClose,
}: {
  workspaceId: string
  streamId: string
  stream: VirtualStream
  onClose: () => void
}) {
  const { openStreamSettings } = useStreamSettings()
  const summary = useLiveAgentSummary(
    workspaceId,
    streamId,
    { companionMode: stream.companionMode, agentBotId: stream.agentBotId ?? null },
    !!stream.e2eEnabled
  )
  const { tools } = summary
  const sessionCommands = useSessionCommandPickers(workspaceId, streamId, {
    agentBotId: stream.agentBotId ?? null,
    agentModel: stream.agentModel ?? null,
  })
  const replyLabels = SETTING_CHOICE_LABELS["stream-replies"]
  const open = (setting: string) => {
    onClose()
    openStreamSettings(streamId, "companion", setting)
  }
  return (
    <div className={RULED_ROWS}>
      <AgentRow
        icon={BotIcon}
        label={settingDef("stream-agent").label}
        value={summary.agentName}
        onSelect={() => open("stream-agent")}
      />
      <AgentRow
        icon={MemoryIcon}
        label={settingDef("stream-replies").label}
        value={summary.replies === CompanionModes.ON ? replyLabels.on : replyLabels.off}
        onSelect={() => open("stream-replies")}
      />
      {tools && <AgentRow icon={Wrench} label="Tool access" value={tools.value} onSelect={() => open(tools.setting)} />}
      {sessionCommands.model && (
        <div className="px-5 py-3">
          <SessionCommandRow
            label={AGENT_MODEL_LABEL}
            picker={sessionCommands.model}
            select={ModelSearchSelect}
            disabled={summary.busy}
          />
        </div>
      )}
      {sessionCommands.thinking && (
        <div className="px-5 py-3">
          <SessionCommandRow label={AGENT_THINKING_LABEL} picker={sessionCommands.thinking} disabled={summary.busy} />
        </div>
      )}
    </div>
  )
}

function AgentRow({
  icon: Icon,
  label,
  value,
  onSelect,
}: {
  icon: LucideIcon
  label: string
  value: string | undefined
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      aria-label={value ? `${label}, ${value}` : label}
      onClick={onSelect}
      className="flex min-h-11 w-full items-center gap-3 px-5 py-2.5 text-left text-sm transition-colors active:bg-muted/80"
    >
      <Icon className="h-[18px] w-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {value && <span className="min-w-0 max-w-[50%] truncate text-muted-foreground">{value}</span>}
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  )
}
