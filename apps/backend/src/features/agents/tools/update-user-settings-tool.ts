import { z } from "zod"
import {
  AGENT_SETTABLE_PREFERENCE_KEYS,
  AgentStepTypes,
  AgentToolNames,
  StreamTypes,
  TOOL_CATEGORIES_BY_NAME,
  type AgentSettablePreferences,
  type AgentSessionRerunCause,
  type StreamType,
} from "@threahq/types"
import { updatePreferencesSchema } from "../../user-preferences"
import { logger } from "../../../lib/logger"
import { defineAgentTool, type AgentToolResult } from "../runtime"
import type { UpdateUserSettingsToolDeps } from "./tool-deps"

const UpdateUserSettingsSchema = updatePreferencesSchema
  .pick(Object.fromEntries(AGENT_SETTABLE_PREFERENCE_KEYS.map((key) => [key, true])) as never)
  .refine((patch) => Object.values(patch as Record<string, unknown>).some((value) => value !== undefined), {
    message: "Provide at least one setting to change",
  })

const PROMPT_BLOCK = `## Changing the user's settings

You can change some of this user's own settings with \`update_user_settings\` — only in their scratchpads, because settings are personal. Pass only the keys that should change.

- \`theme\` — \`light\` | \`dark\` | \`system\`
- \`messageDisplay\` — \`compact\` | \`comfortable\`
- \`dateFormat\` — \`YYYY-MM-DD\` | \`DD/MM/YYYY\` | \`MM/DD/YYYY\`
- \`timeFormat\` — \`24h\` | \`12h\`
- \`timezone\` — IANA name, e.g. \`Europe/Stockholm\`
- \`language\` — BCP-47 code, e.g. \`sv\`
- \`notificationLevel\` — \`all\` | \`mentions\` | \`none\`
- \`unreadOpenPosition\` — \`latest\` (open at the newest message) | \`marker\` (open at the first unread)
- \`workSchedule\` — the user's working week and hours, or \`null\` to fall back to the workspace default

Rules that matter:
- **Only change what they asked for.** A request to switch theme is not permission to also fix their timezone, however obviously wrong it looks. Mention the other thing instead and let them decide.
- **A statement is not a request.** "it's midnight here" is information; "put me on CET" is a request.
- **Say what you changed**, with the values, so it is never a surprise.
- If a change is refused pending their approval, do not retry it — tell them what you wanted to do and why, and ask.
- Anything not listed above — your own scratchpad instructions, which companion runs, keyboard shortcuts, voice settings — you cannot change. Point them at Settings.`

export function canOfferUserSettings(params: {
  rootStreamType: StreamType | null
  rootStreamCreatedBy: string | null
  invokingUserId: string | undefined
  e2eEnabled: boolean
  rerunCause?: AgentSessionRerunCause
}): boolean {
  if (params.rerunCause === "referenced_message_edited") return false
  return (
    params.rootStreamType === StreamTypes.SCRATCHPAD &&
    Boolean(params.invokingUserId) &&
    params.rootStreamCreatedBy === params.invokingUserId &&
    !params.e2eEnabled
  )
}

function displayValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return null
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

export function createUpdateUserSettingsTool(deps: UpdateUserSettingsToolDeps) {
  return defineAgentTool({
    name: AgentToolNames.UPDATE_USER_SETTINGS,
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.UPDATE_USER_SETTINGS],
    description:
      "Change this user's own settings — theme, message display, date/time format, timezone, language, notification level, where an unread stream opens, and their working schedule. Pass only the keys that should change. Only available in the user's own scratchpads. Change only what they asked for, and tell them what you changed.",
    inputSchema: UpdateUserSettingsSchema,
    promptBlock: PROMPT_BLOCK,

    execute: async (rawInput): Promise<AgentToolResult> => {
      const parsed = UpdateUserSettingsSchema.safeParse(rawInput)
      if (!parsed.success) {
        logger.warn({ issues: parsed.error.issues }, "update_user_settings rejected an invalid patch")
        return {
          output: JSON.stringify({
            ok: false,
            error: `Those settings aren't valid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
          }),
        }
      }

      const patch = parsed.data as AgentSettablePreferences
      const patchedKeys = Object.keys(patch).filter((key) => (patch as Record<string, unknown>)[key] !== undefined)

      try {
        const { before, after } = await deps.updateSettings(patch)
        const stored = after as unknown as Record<string, unknown>
        const prior = before as unknown as Record<string, unknown>
        const changedKeys = patchedKeys.filter((key) => !sameValue(prior[key], stored[key]))
        const applied = Object.fromEntries(changedKeys.map((key) => [key, stored[key]]))
        const previous = Object.fromEntries(changedKeys.map((key) => [key, prior[key]]))
        return { output: JSON.stringify({ ok: true, applied, previous }) }
      } catch (error) {
        logger.error({ err: error, patchedKeys }, "update_user_settings failed")
        return {
          output: JSON.stringify({
            ok: false,
            error: error instanceof Error ? error.message : "Could not update settings",
          }),
        }
      }
    },

    trace: {
      stepType: AgentStepTypes.TOOL_CALL,
      formatContent: (_input, result) => {
        const parsed = JSON.parse(result.output) as { ok: boolean; applied?: Record<string, unknown>; error?: string }
        if (!parsed.ok) return `Couldn't change settings: ${parsed.error ?? "unknown error"}`
        const pairs = Object.entries(parsed.applied ?? {}).map(([key, value]) => `${key} → ${JSON.stringify(value)}`)
        return pairs.length > 0 ? `Changed ${pairs.join(", ")}` : "No settings changed — already as asked"
      },
      effects: (_input, result) => {
        const parsed = JSON.parse(result.output) as {
          ok: boolean
          applied?: Record<string, unknown>
          previous?: Record<string, unknown>
        }
        if (!parsed.ok || !parsed.applied) return []
        const previous = parsed.previous ?? {}
        return Object.entries(parsed.applied).map(([key, value]) => {
          const before = displayValue(previous[key])
          const after = displayValue(value)
          return {
            kind: "settings" as const,
            target: key,
            ...(before !== null && after !== null ? { before, after } : {}),
          }
        })
      },
    },
  })
}

export const updateUserSettingsSchema: z.ZodTypeAny = UpdateUserSettingsSchema
