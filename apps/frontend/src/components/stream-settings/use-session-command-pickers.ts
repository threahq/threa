import { useMemo } from "react"
import { toast } from "sonner"
import type {
  BotRuntimePresenceSummary,
  BotSessionStarter,
  CommandArgumentSuggestion,
  CommandInfo,
} from "@threahq/types"
import { selectBotRuntimePresence, sessionConnected } from "@/hooks/use-active-bot-presence"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import { useCommandDispatchQueue } from "@/hooks/use-command-dispatch-queue"
import { useCommandRuns, type CommandRun } from "@/hooks/use-command-failure-restore"
import { useFreshStarter } from "@/hooks/use-session-starters"
import { useStreamCommands } from "@/hooks/use-stream-commands"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"

const SESSION_COMMANDS = ["model", "thinking"] as const
type SessionCommand = (typeof SESSION_COMMANDS)[number]
type SessionValues = Record<SessionCommand, string | null>

export interface SessionCommandValue {
  suggestions: CommandArgumentSuggestion[]
  value: string | null
}

export interface SessionCommandPicker extends SessionCommandValue {
  onPick: (value: string) => void
}

export type SessionCommandValues = Partial<Record<SessionCommand, SessionCommandValue>>
export type SessionCommandPickers = Partial<Record<SessionCommand, SessionCommandPicker>>

interface ScratchpadAgent {
  isDraft: boolean
  agentBotId: string | null
  draftAgentModel: string | null
}

interface ReportingSession {
  reported: string | null
  lastSeenAt: string
}

const NO_SUGGESTIONS: CommandArgumentSuggestion[] = []

const selectStreamAgentModel = streamHydrationFallback(["stream"], (bootstrap) => bootstrap.stream?.agentModel ?? null)

function commandSuggestions(commands: CommandInfo[], name: SessionCommand): CommandArgumentSuggestion[] {
  return commands.find((command) => command.name === name)?.args?.[0]?.suggestions ?? NO_SUGGESTIONS
}

function isOffered(suggestions: CommandArgumentSuggestion[], value: string | null): value is string {
  return value !== null && suggestions.some((suggestion) => suggestion.value === value)
}

function isReportingSession(
  presence: BotRuntimePresenceSummary | null | undefined
): presence is BotRuntimePresenceSummary {
  return (
    !!presence && sessionConnected(presence) && (presence.currentModel != null || presence.currentThinkingLevel != null)
  )
}

function startValues(
  starter: BotSessionStarter | undefined,
  agentModel: string | null,
  modelSuggestions: CommandArgumentSuggestion[]
): SessionValues {
  const startModel = starter?.startModel ?? null
  const startsOnStartModel = agentModel === null || agentModel === startModel
  return {
    model: isOffered(modelSuggestions, agentModel) ? agentModel : startModel,
    thinking: startsOnStartModel ? (starter?.startThinkingLevel ?? null) : null,
  }
}

function shownValue(
  runs: CommandRun[],
  suggestions: CommandArgumentSuggestion[],
  session: ReportingSession | null,
  start: string | null
): string | null {
  const latest = runs.at(-1)
  if (latest?.status === "dispatched" && isOffered(suggestions, latest.payload.args)) return latest.payload.args
  if (!session) return start
  const completed = runs.filter((run) => run.status === "completed").at(-1)
  const completedValue = completed && isOffered(suggestions, completed.payload.args) ? completed.payload.args : null
  const reportedSinceCompletion =
    !!completed?.settledAt && Date.parse(session.lastSeenAt) >= Date.parse(completed.settledAt)
  if (completedValue !== null && (session.reported === null || !reportedSinceCompletion)) return completedValue
  return session.reported
}

export function useSessionCommandValues(
  workspaceId: string,
  streamId: string,
  { isDraft, agentBotId, draftAgentModel }: ScratchpadAgent
): SessionCommandValues {
  const commands = useStreamCommands(workspaceId, streamId)
  const presenceByBot = useCachedStreamBootstrap(
    workspaceId,
    agentBotId ? streamId : undefined,
    selectBotRuntimePresence
  )
  const liveAgentModel = useCachedStreamBootstrap(workspaceId, isDraft ? undefined : streamId, selectStreamAgentModel)
  const starter = useFreshStarter(workspaceId, agentBotId)
  const runs = useCommandRuns(workspaceId, streamId, SESSION_COMMANDS)

  const presence = agentBotId ? presenceByBot?.[agentBotId] : undefined
  const session = isReportingSession(presence) ? presence : null
  const suggestions = useMemo(
    () => ({ model: commandSuggestions(commands, "model"), thinking: commandSuggestions(commands, "thinking") }),
    [commands]
  )
  const reported: SessionValues | null = session && {
    model: session.currentModel ?? null,
    thinking: session.currentThinkingLevel ?? null,
  }
  const start = startValues(starter, isDraft ? draftAgentModel : (liveAgentModel ?? null), suggestions.model)

  const valueFor = (name: SessionCommand): SessionCommandValue | undefined => {
    if (suggestions[name].length === 0) return undefined
    return {
      suggestions: suggestions[name],
      value: shownValue(
        runs.filter((run) => run.payload.name === name),
        suggestions[name],
        session && reported && { reported: reported[name], lastSeenAt: session.lastSeenAt },
        start[name]
      ),
    }
  }

  return { model: valueFor("model"), thinking: valueFor("thinking") }
}

export function useSessionCommandPickers(
  workspaceId: string,
  streamId: string,
  agent: ScratchpadAgent
): SessionCommandPickers {
  const values = useSessionCommandValues(workspaceId, streamId, agent)
  const { queueCommand } = useCommandDispatchQueue(workspaceId, streamId, { publishToTimeline: true })

  const pickerFor = (name: SessionCommand): SessionCommandPicker | undefined => {
    const shown = values[name]
    return (
      shown && {
        ...shown,
        onPick: (value) => {
          queueCommand({ commandMarkdown: `/${name} ${value}`, commandName: name }).catch((error: unknown) =>
            toast.error(error instanceof Error ? error.message : `Couldn't run /${name}`)
          )
        },
      }
    )
  }

  return { model: pickerFor("model"), thinking: pickerFor("thinking") }
}
