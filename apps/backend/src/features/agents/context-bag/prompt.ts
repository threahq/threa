import type { SplitSystemPrompt } from "../companion/prompt/system-prompt"
import type { ResolvedBag } from "./resolve"

export function appendBagToSystemPrompt(systemPrompt: SplitSystemPrompt, bag: ResolvedBag | null): SplitSystemPrompt {
  if (!bag) return systemPrompt
  return {
    stable: [systemPrompt.stable, bag.stable].filter(Boolean).join("\n\n"),
    volatile: [systemPrompt.volatile, bag.delta].filter(Boolean).join("\n\n"),
  }
}
