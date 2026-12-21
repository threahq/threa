import { ChannelIcon } from "@/components/icons"
import { AGENT_OUTCOME_KINDS, type AgentOutcomeKind, type AgentOutcomeState } from "@threahq/types"
import { RemovableValue } from "@/components/ui/removable-value"
import { textTabClassName } from "@/components/ui/text-tab"
import { useStreamName } from "@/hooks/use-stream-name"
import { OUTCOME_KIND_PLURAL } from "@/lib/agent-outcomes/items"
import type { OutcomesFilters as OutcomesFiltersValue } from "./use-outcomes-url-state"

interface OutcomesFiltersProps {
  workspaceId: string
  filters: OutcomesFiltersValue
  onUpdate: (next: Partial<OutcomesFiltersValue>) => void
}

const STATE_CHIPS: Array<{ value: AgentOutcomeState; label: string }> = [
  { value: "outstanding", label: "Outstanding" },
  { value: "settled", label: "Settled" },
  { value: "all", label: "All" },
]

const KIND_CHIPS: Array<{ value: AgentOutcomeKind; label: string }> = AGENT_OUTCOME_KINDS.map((value) => ({
  value,
  label: OUTCOME_KIND_PLURAL[value],
}))

function ToggleChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className={textTabClassName}>
      {label}
    </button>
  )
}

function ScopeChip({
  workspaceId,
  streamId,
  onRemove,
}: {
  workspaceId: string
  streamId: string
  onRemove: () => void
}) {
  const name = useStreamName(workspaceId, streamId, "noun")

  return (
    <RemovableValue className="gap-1 text-sm" removeLabel={`Remove ${name ?? "stream"} scope`} onRemove={onRemove}>
      <ChannelIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="max-w-[12rem] truncate">{name ?? "this stream"}</span>
    </RemovableValue>
  )
}

export function OutcomesFilters({ workspaceId, filters, onUpdate }: OutcomesFiltersProps) {
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-2 px-3 py-2" data-testid="outcomes-chips">
      <div className="flex flex-wrap items-center gap-4">
        {STATE_CHIPS.map((chip) => (
          <ToggleChip
            key={chip.value}
            label={chip.label}
            active={filters.state === chip.value}
            onClick={() => onUpdate({ state: chip.value, selectedOutcomeId: null })}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        {KIND_CHIPS.map((chip) => (
          <ToggleChip
            key={chip.value}
            label={chip.label}
            active={filters.kind === chip.value}
            onClick={() => onUpdate({ kind: filters.kind === chip.value ? null : chip.value, selectedOutcomeId: null })}
          />
        ))}
      </div>
      {filters.streamIds.map((streamId) => (
        <ScopeChip
          key={streamId}
          workspaceId={workspaceId}
          streamId={streamId}
          onRemove={() =>
            onUpdate({ streamIds: filters.streamIds.filter((id) => id !== streamId), selectedOutcomeId: null })
          }
        />
      ))}
    </div>
  )
}
