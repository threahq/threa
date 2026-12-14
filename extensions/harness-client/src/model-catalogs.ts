import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export interface ModelSuggestion {
  value: string
  label?: string
  description?: string
  provider?: string
}

const CLAUDE_BASELINE_MODELS: ModelSuggestion[] = [
  {
    value: "default",
    label: "Default",
    description: "Recommended · whatever the client picks by default",
  },
  {
    value: "opus",
    label: "Opus",
    description: "Most capable · best for everyday, complex tasks",
  },
  {
    value: "sonnet",
    label: "Sonnet",
    description: "Efficient for routine tasks",
  },
  {
    value: "haiku",
    label: "Haiku",
    description: "Fastest for quick answers",
  },
]

/** The extra models Claude Code's /model picker caches in `additionalModelOptionsCache`; each `value` works as `/model <value>`. */
export function discoverAdditionalClaudeModels(configPath = join(homedir(), ".claude.json")): ModelSuggestion[] {
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as { additionalModelOptionsCache?: unknown }
    if (!Array.isArray(parsed.additionalModelOptionsCache)) return []
    const result: ModelSuggestion[] = []
    for (const entry of parsed.additionalModelOptionsCache) {
      if (!entry || typeof entry !== "object") continue
      const candidate = entry as Record<string, unknown>
      if (typeof candidate.value !== "string" || !candidate.value.trim()) continue
      result.push({
        value: candidate.value,
        ...(typeof candidate.label === "string" && { label: candidate.label }),
        ...(typeof candidate.description === "string" && { description: candidate.description }),
      })
    }
    return result
  } catch {
    return []
  }
}

/** Claude Code's baseline aliases plus its cached extras, deduped by display label so a model never lists twice. */
export function claudeModelSuggestions(configPath = join(homedir(), ".claude.json")): ModelSuggestion[] {
  const seen = new Set(CLAUDE_BASELINE_MODELS.map((model) => (model.label ?? model.value).toLowerCase()))
  const discovered = discoverAdditionalClaudeModels(configPath).filter((model) => {
    const key = (model.label ?? model.value).toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return [...CLAUDE_BASELINE_MODELS, ...discovered]
}

interface PiStoreProvider {
  models?: unknown
}

/**
 * Text-input models from Pi's `models-store.json`, as `provider/model` ids `pi --model` takes. The store is Pi's refresh
 * cache, so a model added since its last refresh is missing but still launches when typed.
 */
export function piModelSuggestions(
  storePath = join(homedir(), ".pi", "agent", "models-store.json")
): ModelSuggestion[] {
  try {
    const parsed = JSON.parse(readFileSync(storePath, "utf8")) as Record<string, PiStoreProvider>
    const result: ModelSuggestion[] = []
    for (const [provider, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== "object" || !Array.isArray(entry.models)) continue
      for (const model of entry.models) {
        if (!model || typeof model !== "object") continue
        const candidate = model as Record<string, unknown>
        if (typeof candidate.id !== "string" || !candidate.id.trim()) continue
        if (!Array.isArray(candidate.input) || !candidate.input.includes("text")) continue
        result.push({
          value: `${provider}/${candidate.id}`,
          provider,
          ...(typeof candidate.name === "string" && candidate.name.trim() ? { label: candidate.name } : {}),
        })
      }
    }
    return result
  } catch {
    return []
  }
}
