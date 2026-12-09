import { useEffect, useRef, useState } from "react"
import {
  EFFECTS_PER_SESSION_MAX,
  ToolVerificationStatuses,
  type AgentSessionStep,
  type AgentToolEffect,
} from "@threahq/types"
import { useAgentTrace } from "@/hooks/use-agent-trace"
import { isDescribedEffect } from "@/lib/effect-links"
import { SessionEffectGrid } from "./session-effect-grid"

interface KeyedEffect {
  key: string
  effect: AgentToolEffect
}

function descriptorKey(effect: AgentToolEffect): string {
  return JSON.stringify([effect.kind, effect.label, effect.target, effect.before, effect.after])
}

function keyedStepEffects(steps: AgentSessionStep[]): KeyedEffect[] {
  const out: KeyedEffect[] = []
  for (const step of steps) {
    if (step.verification?.status === ToolVerificationStatuses.DENIED) continue
    for (const [index, effect] of (step.effects ?? []).entries()) {
      if (!isDescribedEffect(effect)) continue
      out.push({ key: `${step.id}:${index}`, effect })
    }
  }
  return out
}

export function LiveSessionEffectGrid({
  workspaceId,
  sessionId,
  priorEffects,
}: {
  workspaceId: string
  sessionId: string
  priorEffects?: AgentToolEffect[]
}) {
  const { steps } = useAgentTrace(workspaceId, sessionId)
  const shownKeys = useRef<Set<string>>(new Set())
  const unclaimedPrior = useRef<Map<string, number> | null>(null)
  if (unclaimedPrior.current === null) {
    unclaimedPrior.current = new Map()
    for (const effect of priorEffects ?? []) {
      const key = descriptorKey(effect)
      unclaimedPrior.current.set(key, (unclaimedPrior.current.get(key) ?? 0) + 1)
    }
  }
  const [effects, setEffects] = useState<AgentToolEffect[]>(() => priorEffects ?? [])

  useEffect(() => {
    const additions: AgentToolEffect[] = []
    for (const entry of keyedStepEffects(steps)) {
      if (shownKeys.current.has(entry.key)) continue
      shownKeys.current.add(entry.key)
      const key = descriptorKey(entry.effect)
      const outstanding = unclaimedPrior.current?.get(key) ?? 0
      if (outstanding > 0) {
        unclaimedPrior.current?.set(key, outstanding - 1)
        continue
      }
      additions.push(entry.effect)
    }
    if (additions.length === 0) return
    setEffects((prev) => [...prev, ...additions].slice(0, EFFECTS_PER_SESSION_MAX))
  }, [steps])

  return <SessionEffectGrid effects={effects} />
}
