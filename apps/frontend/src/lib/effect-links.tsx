import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import {
  AGENT_SETTABLE_PREFERENCE_KEYS,
  EFFECTS_PER_SESSION_MAX,
  type AgentSettablePreferenceKey,
  type AgentToolEffect,
  type ToolEffectKind,
} from "@threahq/types"
import {
  BotIcon,
  MemoryIcon,
  Clock,
  File,
  FileText,
  SquareTerminal,
  type LucideIcon,
  EditIcon,
  SettingsIcon,
} from "@/components/icons"
import { tabOfSetting, type SettingId } from "@/components/settings/settings-registry"
import type { GetSettingsUrl } from "@/hooks/use-setting-href"
import { buildDelegationPath } from "@/lib/stream-links"
import { cn } from "@/lib/utils"
import { MemoPreviewDialog } from "@/components/memo/memo-preview-dialog"

const EFFECT_KIND_NOUNS = {
  settings: "Setting",
  delegation: "Delegation",
  memo: "Memo",
  follow_up: "Follow-up",
  brief: "Brief",
  doc: "Doc",
  subagent: "Subagent",
  other: "Change",
} as const satisfies Record<ToolEffectKind, string>

export function kindNoun(kind: ToolEffectKind): string {
  return EFFECT_KIND_NOUNS[kind] ?? EFFECT_KIND_NOUNS.other
}

const EFFECT_KIND_ICONS = {
  settings: SettingsIcon,
  delegation: SquareTerminal,
  memo: MemoryIcon,
  follow_up: Clock,
  brief: FileText,
  doc: File,
  subagent: BotIcon,
  other: EditIcon,
} as const satisfies Record<ToolEffectKind, LucideIcon>

export function kindIcon(kind: ToolEffectKind): LucideIcon {
  return EFFECT_KIND_ICONS[kind] ?? EFFECT_KIND_ICONS.other
}

export function effectLabel(effect: AgentToolEffect): string {
  return effect.label ?? kindNoun(effect.kind)
}

export const SETTING_BY_PREFERENCE_KEY = {
  theme: "theme",
  messageDisplay: "density",
  unreadOpenPosition: "unread-landing",
  dateFormat: "date-format",
  timeFormat: "time-format",
  timezone: "timezone",
  notificationLevel: "notification-level",
  workSchedule: "working-hours",
  language: null,
} as const satisfies Record<AgentSettablePreferenceKey, SettingId | null>

function settingFor(target: string): SettingId | null {
  if (!AGENT_SETTABLE_PREFERENCE_KEYS.includes(target as AgentSettablePreferenceKey)) return null
  return SETTING_BY_PREFERENCE_KEY[target as AgentSettablePreferenceKey]
}

export interface EffectRouteContext {
  workspaceId: string | null | undefined
  getSettingsUrl?: GetSettingsUrl
}

type EffectResolver = (target: string, workspaceId: string, ctx: EffectRouteContext) => string | null

const EFFECT_ROUTE_RESOLVERS = {
  memo: () => null,
  delegation: (target, workspaceId) => buildDelegationPath(workspaceId, encodeURIComponent(target)),
  settings: (target, _workspaceId, ctx) => {
    const setting = settingFor(target)
    const tab = setting && tabOfSetting(setting)
    if (!setting || !tab || !ctx.getSettingsUrl) return null
    return ctx.getSettingsUrl(tab, setting)
  },
  follow_up: () => null,
  brief: () => null,
  doc: (target, workspaceId) => `/w/${workspaceId}/s/${encodeURIComponent(target)}`,
  subagent: () => null,
  other: () => null,
} as const satisfies Record<ToolEffectKind, EffectResolver>

export function resolveEffectPath(effect: AgentToolEffect, ctx: EffectRouteContext): string | null {
  if (!effect.target || !ctx.workspaceId) return null
  const resolver = EFFECT_ROUTE_RESOLVERS[effect.kind]
  if (!resolver) return null
  return resolver(effect.target, ctx.workspaceId, ctx)
}

export function effectDiff(effect: AgentToolEffect): { before?: string; after: string } | null {
  if (effect.after === undefined) return null
  return { ...(effect.before !== undefined ? { before: effect.before } : {}), after: effect.after }
}

export function isDescribedEffect(effect: AgentToolEffect): boolean {
  return (
    effect.label !== undefined ||
    effect.target !== undefined ||
    effect.before !== undefined ||
    effect.after !== undefined
  )
}

export function unionSessionEffects(
  ...payloads: Array<{ effects?: AgentToolEffect[] } | null | undefined>
): AgentToolEffect[] {
  const seen = new Set<string>()
  const out: AgentToolEffect[] = []
  for (const payload of payloads) {
    const added: string[] = []
    for (const effect of payload?.effects ?? []) {
      const key = JSON.stringify([effect.kind, effect.label, effect.target, effect.before, effect.after])
      if (seen.has(key)) continue
      added.push(key)
      out.push(effect)
    }
    for (const key of added) seen.add(key)
  }
  return out.slice(0, EFFECTS_PER_SESSION_MAX)
}

export function EffectRowContent({ effect, trailing }: { effect: AgentToolEffect; trailing?: ReactNode }) {
  const diff = effectDiff(effect)
  const Icon = kindIcon(effect.kind)
  return (
    <>
      <Icon aria-hidden className="h-3 w-3 shrink-0 opacity-70" />
      <span className={cn("truncate", diff ? "max-w-[55%] shrink-0" : "min-w-0")}>{effectLabel(effect)}</span>
      {diff && (
        <span className="min-w-0 truncate text-muted-foreground/70">
          {diff.before !== undefined && `${diff.before} `}→ {diff.after}
        </span>
      )}
      {trailing}
    </>
  )
}

const EFFECT_ROW_VARIANTS = {
  grid: {
    interactive:
      "flex min-w-0 items-center gap-1.5 py-[3px] text-left text-muted-foreground no-underline transition-colors hover:text-primary",
    inert: "flex min-w-0 items-center gap-1.5 py-[3px] text-muted-foreground/60",
    chevron: "ml-auto shrink-0 text-muted-foreground/50",
  },
  list: {
    interactive: "flex min-w-0 items-center gap-1.5 text-left text-primary hover:underline",
    inert: "flex min-w-0 items-center gap-1.5 text-muted-foreground",
    chevron: "shrink-0 text-muted-foreground/60",
  },
} as const

export type EffectRowVariant = keyof typeof EFFECT_ROW_VARIANTS

export function EffectRow({
  effect,
  workspaceId,
  getSettingsUrl,
  variant,
  className,
}: {
  effect: AgentToolEffect
  workspaceId: string | null | undefined
  getSettingsUrl?: GetSettingsUrl
  variant: EffectRowVariant
  className?: string
}) {
  const [memoOpen, setMemoOpen] = useState(false)
  const styles = EFFECT_ROW_VARIANTS[variant]
  const chevron = (
    <span aria-hidden className={styles.chevron}>
      ›
    </span>
  )

  if (effect.kind === "memo" && effect.target && workspaceId) {
    return (
      <>
        <button
          type="button"
          onClick={() => setMemoOpen(true)}
          aria-haspopup="dialog"
          className={cn(styles.interactive, className)}
        >
          <EffectRowContent effect={effect} trailing={chevron} />
        </button>
        <MemoPreviewDialog
          open={memoOpen}
          onOpenChange={setMemoOpen}
          workspaceId={workspaceId}
          memoId={effect.target}
          fallbackTitle={effectLabel(effect)}
        />
      </>
    )
  }

  const path = resolveEffectPath(effect, { workspaceId, getSettingsUrl })
  if (!path) {
    return (
      <span className={cn(styles.inert, className)}>
        <EffectRowContent effect={effect} />
      </span>
    )
  }

  return (
    <Link to={path} className={cn(styles.interactive, className)}>
      <EffectRowContent effect={effect} trailing={chevron} />
    </Link>
  )
}
