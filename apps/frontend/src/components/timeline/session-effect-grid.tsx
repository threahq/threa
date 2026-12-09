import { useParams } from "react-router-dom"
import type { AgentToolEffect } from "@threahq/types"
import { useOptionalSettings } from "@/contexts"
import { EffectRow } from "@/lib/effect-links"

export function SessionEffectGrid({ effects }: { effects: AgentToolEffect[] }) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const settings = useOptionalSettings()

  if (effects.length === 0) return null

  const lastSpansBoth = effects.length % 2 === 1

  return (
    <div className="effect-grid-host mt-1 px-3.5 text-[11px]">
      <div className="effect-grid gap-x-4">
        {effects.map((effect, index) => (
          <EffectRow
            key={`${effect.kind}-${effect.target ?? ""}-${index}`}
            effect={effect}
            workspaceId={workspaceId}
            getSettingsUrl={settings?.getSettingsUrl}
            variant="grid"
            className={lastSpansBoth && index === effects.length - 1 ? "effect-grid-span" : undefined}
          />
        ))}
      </div>
    </div>
  )
}
