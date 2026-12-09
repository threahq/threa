import { EFFECTS_PER_SESSION_MAX, type AgentToolEffect } from "@threahq/types"

type StepWithEffects = { effects?: AgentToolEffect[] }

export function collectSessionEffects(steps: StepWithEffects[]): AgentToolEffect[] {
  const indexByKey = new Map<string, number>()
  const collected: AgentToolEffect[] = []

  for (const step of steps) {
    for (const effect of step.effects ?? []) {
      const key = `${effect.kind}|${effect.target ?? ""}|${effect.label ?? ""}`
      const existingIndex = indexByKey.get(key)

      if (existingIndex === undefined) {
        if (collected.length >= EFFECTS_PER_SESSION_MAX) continue
        indexByKey.set(key, collected.length)
        collected.push(effect)
        continue
      }

      const first = collected[existingIndex]!
      const merged: AgentToolEffect = { ...first }
      if (effect.after !== undefined) merged.after = effect.after
      collected[existingIndex] = merged
    }
  }

  return collected.map((effect) => {
    if (effect.before === undefined || effect.before !== effect.after) return effect
    const { before: _b, after: _a, ...rest } = effect
    return rest
  })
}
