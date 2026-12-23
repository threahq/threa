import type { ModelSuggestionInfo, SessionControlActuator } from "@threahq/remote-session"
import { HermesApiError, type HermesRunsClient, type ModelChoice, type ModelOptions } from "./hermes-client"
import type { HermesTurnRunner } from "./run-bridge"

/** Threa catalog names only; the plan's "new conversation" is the catalog's `clear`. */
export const HERMES_SESSION_CONTROL_COMMANDS = ["stop", "status", "model", "clear"] as const

const MAX_AMBIGUOUS_CANDIDATES = 8
const MODEL_OPTIONS_TIMEOUT_MS = 60_000

export interface HermesSessionControl extends SessionControlActuator {
  /** Load the model picker's options; rejects when they could not be loaded. */
  loadOptions(): Promise<void>
  /** Lock a scratchpad's conversation to the model named exactly `provider::model`; throws when it can't. */
  startOn(pick: string, rootStreamId: string): Promise<void>
  /** Give a freshly forked thread conversation the model its source was locked to. */
  inheritModel(sourceId: string, forkId: string): Promise<void>
}

function choicesOf(options: ModelOptions): ModelChoice[] {
  return options.providers.flatMap((provider) => provider.models.map((model) => ({ provider: provider.slug, model })))
}

function label(choice: ModelChoice): string {
  return `${choice.provider}::${choice.model}`
}

/** Exact `provider::model`, then an unambiguous model id, then a case-insensitive substring. */
export function matchModel(choices: readonly ModelChoice[], arg: string): ModelChoice[] {
  const needle = arg.trim()
  if (needle.length === 0) return []
  const exactPair = choices.filter((choice) => label(choice) === needle)
  if (exactPair.length > 0) return exactPair
  const exactModel = choices.filter((choice) => choice.model === needle)
  if (exactModel.length === 1) return exactModel
  const lowered = needle.toLowerCase()
  return choices.filter((choice) => label(choice).toLowerCase().includes(lowered))
}

export function suggestionsFrom(options: ModelOptions): ModelSuggestionInfo[] {
  const names = new Map(options.providers.map((provider) => [provider.slug, provider.name ?? provider.slug]))
  return choicesOf(options).map((choice) => {
    const provider = names.get(choice.provider) ?? choice.provider
    return { value: label(choice), label: choice.model, description: provider, provider }
  })
}

export function loadModelOptions(client: HermesRunsClient): Promise<ModelOptions> {
  return client.listModelOptions(AbortSignal.timeout(MODEL_OPTIONS_TIMEOUT_MS))
}

/** What a session can start on: every model, and the one the gateway uses when none is picked. */
export function startCapabilities(options: ModelOptions): Record<string, unknown> {
  const modelSuggestions = suggestionsFrom(options)
  const { provider, model } = options
  const startModel = provider && model ? label({ provider, model }) : undefined
  return {
    modelSuggestions,
    ...(modelSuggestions.some((suggestion) => suggestion.value === startModel) ? { startModel } : {}),
  }
}

export function createHermesSessionControl(
  runner: HermesTurnRunner,
  client: HermesRunsClient,
  log: (message: string) => void = () => {}
): HermesSessionControl {
  let suggestions: ModelSuggestionInfo[] = []

  async function status(rootStreamId: string): Promise<string> {
    const conversationId = runner.conversationFor(rootStreamId)
    const lines = [`Conversation: \`${conversationId}\``]
    const open = runner.openRuns()
    if (open.length === 0) lines.push("No run is open.")
    else {
      for (const run of open) {
        const state = await client
          .getRun(run.runId)
          .then((result) => result.status)
          .catch((error) => `status unavailable: ${error instanceof Error ? error.message : String(error)}`)
        lines.push(`Run \`${run.runId}\` (${state}) in \`${run.streamId}\``)
      }
    }
    const lockedModel = runner.lockedModel(conversationId)
    if (lockedModel) lines.push(`Model: \`${label(lockedModel)}\``)
    lines.push(`Gateway: ${client.baseUrl}`)
    return lines.join("\n")
  }

  async function setModel(
    arg: string,
    rootStreamId: string
  ): Promise<{ ok: boolean; summary?: string; message?: string }> {
    let options: ModelOptions
    try {
      options = await client.listModelOptions()
    } catch (error) {
      return { ok: false, message: `Could not read the Hermes model options: ${errorText(error)}` }
    }
    const matches = matchModel(choicesOf(options), arg)
    if (matches.length === 0) return { ok: false, message: `No model matches "${arg.trim()}".` }
    if (matches.length > 1) {
      const candidates = matches.slice(0, MAX_AMBIGUOUS_CANDIDATES).map(label)
      const more = matches.length > candidates.length ? ` (and ${matches.length - candidates.length} more)` : ""
      return { ok: false, message: `"${arg.trim()}" matches several models: ${candidates.join(", ")}${more}` }
    }
    const choice = matches[0]!
    const failure = await lockModel(runner.conversationFor(rootStreamId), choice)
    if (failure) return { ok: false, message: failure }
    const unlocked: string[] = []
    for (const forkId of runner.forkedConversations()) {
      const forkFailure = await lockModel(forkId, choice)
      if (forkFailure) unlocked.push(`\`${forkId}\`: ${forkFailure}`)
    }
    if (unlocked.length > 0) {
      return {
        ok: true,
        message: `Set the model to ${label(choice)}, but these threads keep their model. ${unlocked.join("; ")}`,
      }
    }
    return { ok: true, summary: `Set the model to ${label(choice)}` }
  }

  /** Lock a conversation to a model; returns the failure message, or undefined once locked. */
  async function lockModel(conversationId: string, choice: ModelChoice): Promise<string | undefined> {
    try {
      await client.createSession(conversationId)
    } catch (error) {
      if (!(error instanceof HermesApiError && error.status === 409)) {
        return `Could not create the Hermes session: ${errorText(error)}`
      }
    }
    let locked: ModelChoice
    try {
      const runtime = await client.lockSessionModel(conversationId, choice)
      locked = { provider: runtime.provider, model: runtime.model }
    } catch (error) {
      return `Could not set the model: ${errorText(error)}`
    }
    runner.recordModel(conversationId, locked)
    return undefined
  }

  async function clear(rootStreamId: string): Promise<{ ok: boolean; summary?: string; message?: string }> {
    if (runner.hasOpenTurns(rootStreamId)) {
      return { ok: false, message: "Stop the running turn first (/stop)." }
    }
    const previous = runner.lockedModel(runner.conversationFor(rootStreamId))
    const conversationId = runner.bumpConversation(rootStreamId)
    if (!previous) return { ok: true, summary: "Started a new conversation" }
    const failure = await lockModel(conversationId, previous)
    if (failure) {
      return {
        ok: true,
        message: `Started a new conversation, but it runs on the gateway default model. ${failure}`,
      }
    }
    return { ok: true, summary: `Started a new conversation, model stays ${label(previous)}` }
  }

  return {
    commands: [...HERMES_SESSION_CONTROL_COMMANDS],
    get modelSuggestions() {
      return suggestions
    },
    interrupt: (streamId) => runner.interrupt(streamId),
    steer: (text, streamId) => runner.steer(text, streamId),
    inheritModel: async (sourceId, forkId) => {
      const lockedModel = runner.lockedModel(sourceId)
      if (!lockedModel) return
      const failure = await lockModel(forkId, lockedModel)
      if (failure) log(`thread conversation ${forkId} runs on the gateway default model: ${failure}`)
    },
    startOn: async (pick, rootStreamId) => {
      const choice = choicesOf(await loadModelOptions(client)).find((candidate) => label(candidate) === pick)
      if (!choice) throw new Error(`Hermes does not offer the picked model ${pick}.`)
      const failure = await lockModel(runner.conversationFor(rootStreamId), choice)
      if (failure) throw new Error(failure)
    },
    loadOptions: async () => {
      suggestions = suggestionsFrom(await loadModelOptions(client))
    },
    runCommand: async (name, args, context) => {
      switch (name) {
        case "status":
          return { ok: true, message: await status(context.rootStreamId) }
        case "model":
          return await setModel(args, context.rootStreamId)
        case "clear":
          return await clear(context.rootStreamId)
        default:
          return { ok: false, message: `The Hermes connector does not run /${name}.` }
      }
    },
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
