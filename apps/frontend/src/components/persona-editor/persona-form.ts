import {
  SYSTEM_PERSONA_EDITABLE_FIELDS,
  type AgentToolName,
  type BrevityPreset,
  type PersonaConfigPatch,
  type PersonaCustomConfig,
  type ModelCatalogEntry,
  type PersonaResolvedConfig,
  type TonePreset,
} from "@threahq/types"
import { unlistedModelEntry } from "@/components/model-picker/model-groups"

export function buildModelOptions(
  available: readonly ModelCatalogEntry[],
  extras: (string | null | undefined)[]
): ModelCatalogEntry[] {
  const options = [...available]
  for (const id of extras) {
    if (id && !options.some((option) => option.id === id)) options.unshift(unlistedModelEntry(id))
  }
  return options
}

export interface PersonaFormValues {
  name: string
  description: string | null
  avatarEmoji: string | null
  systemPrompt: string
  model: string
  escalationModel: string | null
  temperature: number | null
  maxTokens: number | null
  enabledTools: AgentToolName[]
  tonePreset: TonePreset | null
  brevityPreset: BrevityPreset | null
  tonePrompt: string | null
  brevityPrompt: string | null
}

export type PersonaFormField = keyof PersonaFormValues

export const PERSONA_FORM_FIELDS = [
  "name",
  "description",
  "avatarEmoji",
  "systemPrompt",
  "model",
  "escalationModel",
  "temperature",
  "maxTokens",
  "enabledTools",
  "tonePreset",
  "brevityPreset",
  "tonePrompt",
  "brevityPrompt",
] as const satisfies readonly PersonaFormField[]

const _exhaustive: PersonaFormField extends (typeof PERSONA_FORM_FIELDS)[number] ? true : never = true
void _exhaustive

export const BUILTIN_EDITABLE_FIELDS = SYSTEM_PERSONA_EDITABLE_FIELDS as readonly PersonaFormField[]

export const CUSTOM_EDITABLE_FIELDS = [
  "name",
  "description",
  "avatarEmoji",
  "systemPrompt",
  "model",
  "escalationModel",
  "temperature",
  "maxTokens",
  "enabledTools",
  "tonePrompt",
  "brevityPrompt",
] as const satisfies readonly PersonaFormField[]

const _customExhaustive: keyof PersonaCustomConfig extends (typeof CUSTOM_EDITABLE_FIELDS)[number] ? true : never = true
void _customExhaustive

export function toCustomConfig(values: PersonaFormValues): PersonaCustomConfig {
  return {
    name: values.name,
    description: values.description,
    avatarEmoji: values.avatarEmoji,
    systemPrompt: values.systemPrompt,
    model: values.model,
    escalationModel: values.escalationModel,
    temperature: values.temperature,
    maxTokens: values.maxTokens,
    enabledTools: values.enabledTools,
    tonePrompt: values.tonePrompt,
    brevityPrompt: values.brevityPrompt,
  }
}

export function valuesEqual(a: PersonaFormValues, b: PersonaFormValues, fields: readonly PersonaFormField[]): boolean {
  for (const field of fields) {
    if (field === "enabledTools") {
      if (!toolsEqual(a.enabledTools, b.enabledTools)) return false
      continue
    }
    if (!Object.is(a[field], b[field])) return false
  }
  return true
}

export type SyncState = "idle" | "syncing" | "synced" | "error"

export function syncHintText(sync: SyncState): string {
  switch (sync) {
    case "syncing":
      return "Syncing draft…"
    case "synced":
      return "Draft synced — Save applies it"
    case "error":
      return "Draft not synced"
    default:
      return ""
  }
}

function cloneField(value: unknown): unknown {
  return Array.isArray(value) ? [...value] : value
}

export function toFormValues(config: PersonaResolvedConfig): PersonaFormValues {
  const values = {} as Record<PersonaFormField, unknown>
  for (const field of PERSONA_FORM_FIELDS) values[field] = cloneField(config[field])
  return values as PersonaFormValues
}

export function applyPatch(defaults: PersonaResolvedConfig, patch: PersonaConfigPatch | null): PersonaFormValues {
  const base = toFormValues(defaults) as Record<PersonaFormField, unknown>
  if (!patch) return base as PersonaFormValues
  for (const field of PERSONA_FORM_FIELDS) {
    const value = patch[field]
    if (value !== undefined) base[field] = cloneField(value)
  }
  return base as PersonaFormValues
}

function toolsEqual(a: AgentToolName[], b: readonly AgentToolName[]): boolean {
  if (a.length !== b.length) return false
  const bSet = new Set(b)
  return a.every((tool) => bSet.has(tool))
}

export function isFieldOverridden(
  values: PersonaFormValues,
  defaults: PersonaResolvedConfig,
  field: PersonaFormField
): boolean {
  if (field === "enabledTools") return !toolsEqual(values.enabledTools, defaults.enabledTools)
  return !Object.is(values[field], defaults[field])
}

export function computeSparsePatch(
  values: PersonaFormValues,
  baseline: PersonaResolvedConfig,
  fields: readonly PersonaFormField[] = PERSONA_FORM_FIELDS
): PersonaConfigPatch {
  const patch = {} as Record<PersonaFormField, unknown>
  for (const field of fields) {
    if (isFieldOverridden(values, baseline, field)) patch[field] = cloneField(values[field])
  }
  return patch as PersonaConfigPatch
}

export const PERSONA_FIELD_LABELS: Record<PersonaFormField, string> = {
  name: "name",
  description: "description",
  avatarEmoji: "avatar",
  systemPrompt: "system prompt",
  model: "model",
  escalationModel: "escalation model",
  temperature: "temperature",
  maxTokens: "max tokens",
  enabledTools: "tools",
  tonePreset: "tone",
  brevityPreset: "brevity",
  tonePrompt: "tone",
  brevityPrompt: "brevity",
}

export function changedPatchFields(prev: PersonaConfigPatch, next: PersonaConfigPatch): PersonaFormField[] {
  const changed: PersonaFormField[] = []
  for (const field of PERSONA_FORM_FIELDS) {
    if (field === "enabledTools") {
      const a = prev.enabledTools
      const b = next.enabledTools
      if ((a === undefined) !== (b === undefined) || (a && b && !toolsEqual([...a], b))) changed.push(field)
      continue
    }
    if (!Object.is(prev[field], next[field])) changed.push(field)
  }
  return changed
}

export function patchesEqual(a: PersonaConfigPatch, b: PersonaConfigPatch): boolean {
  return changedPatchFields(a, b).length === 0
}
