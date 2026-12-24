import { ARIADNE_PERSONA_SLUG, type PersonaListItem } from "@threahq/types"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { PersonaListAvatar } from "@/components/persona-avatar"
import { BotAvatar } from "@/components/workspace-settings/bot-avatar"
import type { AgentBot } from "@/hooks/use-active-bot-presence"
import { cn } from "@/lib/utils"

export type CompanionPersona = Pick<PersonaListItem, "id" | "slug" | "name" | "avatarEmoji" | "avatarUrl" | "kind">

export interface CompanionSelection {
  selectedPersonaId: string | undefined
  selectedPersona: CompanionPersona | undefined
  companionName: string
}

export const COMPANION_DEFAULT_OPTION_VALUE = "__workspace_default__"

export function companionPickerValue(
  personas: CompanionPersona[] | undefined,
  companionPersonaId: string | null | undefined
): string {
  return companionPersonaId && personas?.some((p) => p.id === companionPersonaId)
    ? companionPersonaId
    : COMPANION_DEFAULT_OPTION_VALUE
}

export function companionPointerFromPickerValue(value: string): string | null {
  return value === COMPANION_DEFAULT_OPTION_VALUE ? null : value
}

export function resolveCompanionSelection(
  personas: CompanionPersona[] | undefined,
  companionPersonaId: string | null | undefined,
  defaultPersona?: CompanionPersona
): CompanionSelection {
  const fallback = defaultPersona ?? personas?.find((p) => p.slug === ARIADNE_PERSONA_SLUG)
  const pointed = companionPersonaId ? personas?.find((p) => p.id === companionPersonaId) : undefined
  const selectedPersona = pointed ?? fallback
  return { selectedPersonaId: selectedPersona?.id, selectedPersona, companionName: selectedPersona?.name ?? "Ariadne" }
}

export interface CompanionDefaultBadges {
  workspaceDefaultId?: string
  personalDefaultId?: string
}

export const COMPANION_DEFAULT_TAGS = { personal: "Your default", workspace: "Workspace default" } as const

function defaultBadgeLabel(personaId: string, badges: CompanionDefaultBadges | undefined): string | null {
  if (!badges) return null
  if (badges.personalDefaultId === personaId) return COMPANION_DEFAULT_TAGS.personal
  if (badges.workspaceDefaultId === personaId) return COMPANION_DEFAULT_TAGS.workspace
  return null
}

export function companionRowBadges(
  persona: Pick<CompanionPersona, "id" | "kind">,
  badges: CompanionDefaultBadges | undefined
): { defaultBadge: string | null; isPersonal: boolean } {
  return { defaultBadge: defaultBadgeLabel(persona.id, badges), isPersonal: persona.kind === "personal" }
}

const CANT_START_NOW = "Can't start right now"

const BOT_OPTION_PREFIX = "bot:"

export function botPickerValue(botId: string): string {
  return `${BOT_OPTION_PREFIX}${botId}`
}

export function botIdFromPickerValue(value: string): string | null {
  return value.startsWith(BOT_OPTION_PREFIX) ? value.slice(BOT_OPTION_PREFIX.length) : null
}

function agentConnectionState(connected: boolean): string {
  return connected ? "connected" : "not connected"
}

export function agentConnectionLabel({ bot, connected }: AgentBot): string {
  return `${bot.name} is ${agentConnectionState(connected)}`
}

export function AgentStatusDot({ connected }: { connected: boolean }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "inline-block size-2 shrink-0 rounded-full",
          connected ? "bg-emerald-500" : "bg-muted-foreground/40"
        )}
      />
      <span className="sr-only">{agentConnectionState(connected)}</span>
    </>
  )
}

interface CompanionAgentSelectProps {
  workspaceId: string
  personas: CompanionPersona[]
  bots?: AgentBot[]
  currentBot?: AgentBot | null
  offerUnstartable?: boolean
  value: string | undefined
  onChange: (value: string) => void
  disabled?: boolean
  triggerClassName?: string
  defaultOption?: { persona: CompanionPersona | undefined; tag: string }
  defaultBadges?: CompanionDefaultBadges
  "aria-labelledby"?: string
  "aria-describedby"?: string
}

export function CompanionAgentSelect({
  workspaceId,
  personas,
  bots,
  currentBot,
  offerUnstartable,
  value,
  onChange,
  disabled,
  triggerClassName,
  defaultOption,
  defaultBadges,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
}: CompanionAgentSelectProps) {
  const hydrating = personas.length === 0
  const unofferedCurrentBot =
    currentBot && value === botPickerValue(currentBot.bot.id) && !bots?.some(({ bot }) => bot.id === currentBot.bot.id)
      ? currentBot
      : null
  return (
    <Select value={hydrating ? undefined : value} onValueChange={onChange} disabled={disabled || hydrating}>
      <SelectTrigger
        className={triggerClassName}
        aria-label={labelledBy ? undefined : "Companion agent"}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
      >
        <SelectValue placeholder={hydrating ? "Loading agents…" : "Select an agent"}>
          {unofferedCurrentBot ? <BotOption workspaceId={workspaceId} agent={unofferedCurrentBot} /> : undefined}
        </SelectValue>
      </SelectTrigger>
      <CompanionAgentOptions
        workspaceId={workspaceId}
        personas={personas}
        bots={bots}
        currentBot={currentBot}
        offerUnstartable={offerUnstartable}
        defaultOption={defaultOption}
        defaultBadges={defaultBadges}
      />
    </Select>
  )
}

type CompanionAgentOptionsProps = Pick<
  CompanionAgentSelectProps,
  "workspaceId" | "personas" | "bots" | "currentBot" | "offerUnstartable" | "defaultOption" | "defaultBadges"
>

export function CompanionAgentOptions({
  workspaceId,
  personas,
  bots,
  currentBot,
  offerUnstartable = false,
  defaultOption,
  defaultBadges,
}: CompanionAgentOptionsProps) {
  return (
    <SelectContent>
      {defaultOption && (
        <SelectItem value={COMPANION_DEFAULT_OPTION_VALUE}>
          <CompanionOption workspaceId={workspaceId} persona={defaultOption.persona} tags={[defaultOption.tag]} />
        </SelectItem>
      )}
      {personas.map((persona) => {
        const { defaultBadge, isPersonal } = companionRowBadges(persona, defaultBadges)
        return (
          <SelectItem key={persona.id} value={persona.id}>
            <CompanionOption
              workspaceId={workspaceId}
              persona={persona}
              tags={[defaultBadge, isPersonal ? "Personal" : null]}
            />
          </SelectItem>
        )
      })}
      {bots && bots.length > 0 && (
        <>
          <SelectSeparator />
          <SelectGroup>
            {bots.map((offered) => {
              const agent = currentBot?.bot.id === offered.bot.id ? currentBot : offered
              const blocked = !offerUnstartable && !agent.canStart
              return (
                <SelectItem
                  key={agent.bot.id}
                  value={botPickerValue(agent.bot.id)}
                  disabled={blocked}
                  description={blocked ? CANT_START_NOW : undefined}
                >
                  <BotOption workspaceId={workspaceId} agent={agent} />
                </SelectItem>
              )
            })}
          </SelectGroup>
        </>
      )}
    </SelectContent>
  )
}

function BotOption({ workspaceId, agent }: { workspaceId: string; agent: AgentBot }) {
  return (
    <span className="flex items-center gap-2">
      <span aria-hidden="true">
        <BotAvatar workspaceId={workspaceId} bot={agent.bot} size={20} />
      </span>
      <span className="truncate">{agent.bot.name}</span>
      <AgentStatusDot connected={agent.connected} />
    </span>
  )
}

function CompanionOption({
  workspaceId,
  persona,
  tags,
}: {
  workspaceId: string
  persona: CompanionPersona | undefined
  tags: readonly (string | null)[]
}) {
  return (
    <span className="flex items-center gap-2">
      {persona && <PersonaListAvatar workspaceId={workspaceId} persona={persona} size="xs" />}
      <span className="truncate">{persona?.name ?? "Ariadne"}</span>
      {tags.map(
        (tag) =>
          tag && (
            <span key={tag} className="shrink-0 text-xs text-muted-foreground">
              {tag}
            </span>
          )
      )}
    </span>
  )
}
