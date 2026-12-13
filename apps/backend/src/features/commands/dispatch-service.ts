import type { Pool } from "pg"
import { parseMarkdown } from "@threahq/prosemirror"
import {
  AuthorTypes,
  BotInvocationCapabilities,
  BotInvocationTriggers,
  BotRuntimeKinds,
  CommandKinds,
} from "@threahq/types"
import type { BotRuntimeKind, CommandDispatchedPayload } from "@threahq/types"
import { withTransaction, type Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import {
  commandRequiresWritableAuthority,
  type CommandAvailabilityService,
  type RuntimeCommandTarget,
} from "./availability"
import type { BotRuntimeService } from "../bot-runtimes"
import { buildRuntimeCommandInvocationMetadata, insertCommandDispatchedEvent } from "./events"
import { CommandDispatchRepository } from "./repository"
import {
  assertViewerStreamWritable,
  resolveLockedStreamAuthorities,
  StreamEventRepository,
  type StreamEvent,
} from "../streams"
import { MESSAGE_METADATA_COMMAND_KEY, MESSAGE_METADATA_REPLY_IN_THREAD_KEY, type EventService } from "../messaging"
import { THREAD_COMMAND } from "./thread-command"

interface Dependencies {
  pool: Pool
  commandAvailabilityService: CommandAvailabilityService
  botRuntimeService: BotRuntimeService
  eventService: EventService
}

export interface ClaimedCommandDispatch {
  commandId: string
  command: string
  args: string
  event: StreamEvent
}

interface ReplayParams {
  workspaceId: string
  userId: string
  streamId: string
  clientCommandId: string
}

export interface CommandDispatchParams {
  workspaceId: string
  userId: string
  streamId: string
  clientCommandId?: string
  conversationId?: string
  commandId: string
  eventId: string
  commandString: string
  name: string
  args: string
}

export function resolveRuntimeInvocationRouting(
  commandName: string,
  runtimeKind: BotRuntimeKind
): {
  trigger: (typeof BotInvocationTriggers)[keyof typeof BotInvocationTriggers]
  requiredCapability: (typeof BotInvocationCapabilities)[keyof typeof BotInvocationCapabilities]
} {
  if (
    commandName === "stop" ||
    commandName === "kick" ||
    ((commandName === "reconnect" || commandName === "clear" || commandName === "key") &&
      runtimeKind === BotRuntimeKinds.PI_LOCAL)
  ) {
    return {
      trigger: BotInvocationTriggers.SESSION_CONTROL,
      requiredCapability:
        runtimeKind === BotRuntimeKinds.PI_LOCAL
          ? BotInvocationCapabilities.ACTIVE_SCRATCHPAD
          : BotInvocationCapabilities.SESSION_CONTROL,
    }
  }
  if (commandName === "reconnect" && runtimeKind === BotRuntimeKinds.CLAUDE_CODE_CHANNEL) {
    return {
      trigger: BotInvocationTriggers.SESSION_CONTROL,
      requiredCapability: BotInvocationCapabilities.SESSION_CONTROL,
    }
  }
  return {
    trigger: BotInvocationTriggers.SESSION_CONTROL,
    requiredCapability: BotInvocationCapabilities.SESSION_CONTROL,
  }
}

async function findCommandDispatchReplay(db: Querier, params: ReplayParams): Promise<ClaimedCommandDispatch | null> {
  const existing = await CommandDispatchRepository.findByClientId(db, params)
  if (!existing) return null
  const event = await StreamEventRepository.findById(db, params.workspaceId, existing.eventId)
  if (!event) throw new Error("Command dispatch event missing after idempotency lookup")
  const payload = event.payload as CommandDispatchedPayload
  return { commandId: existing.commandId, command: payload.name, args: payload.args, event }
}

async function claimOrReplayCommandDispatch(
  db: Querier,
  params: {
    workspaceId: string
    userId: string
    streamId: string
    clientCommandId?: string
    commandId: string
    eventId: string
  }
): Promise<ClaimedCommandDispatch | null> {
  if (!params.clientCommandId) return null

  const claimed = await CommandDispatchRepository.claim(db, {
    commandId: params.commandId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    streamId: params.streamId,
    clientCommandId: params.clientCommandId,
    eventId: params.eventId,
  })
  if (claimed) return null

  const replay = await findCommandDispatchReplay(db, {
    workspaceId: params.workspaceId,
    userId: params.userId,
    streamId: params.streamId,
    clientCommandId: params.clientCommandId,
  })
  if (!replay) throw new Error("Command dispatch idempotency row missing after conflict")
  return replay
}

export class CommandDispatchService {
  constructor(private readonly deps: Dependencies) {}

  findReplay(params: ReplayParams): Promise<ClaimedCommandDispatch | null> {
    return withTransaction(this.deps.pool, async (client) => {
      await resolveLockedStreamAuthorities(client, {
        workspaceId: params.workspaceId,
        streamIds: [params.streamId],
        principal: { kind: "user", userId: params.userId },
      })
      return findCommandDispatchReplay(client, params)
    })
  }

  dispatchServer(params: CommandDispatchParams): Promise<ClaimedCommandDispatch> {
    const { workspaceId, userId, streamId, clientCommandId, conversationId, commandId, eventId, name, args } = params
    return withTransaction(this.deps.pool, async (client) => {
      const [authority] = await resolveLockedStreamAuthorities(client, {
        workspaceId,
        streamIds: [streamId],
        principal: { kind: "user", userId },
      })
      const committedReplay = clientCommandId
        ? await findCommandDispatchReplay(client, { workspaceId, userId, streamId, clientCommandId })
        : null
      if (committedReplay) return committedReplay
      if (commandRequiresWritableAuthority(name)) assertViewerStreamWritable(authority.state)

      const replay = await claimOrReplayCommandDispatch(client, {
        workspaceId,
        userId,
        streamId,
        clientCommandId,
        commandId,
        eventId,
      })
      if (replay) return replay

      const current = await this.deps.commandAvailabilityService.resolveCommandInTransaction(
        client,
        {
          workspaceId,
          userId,
          streamId,
          name,
        },
        { includeReadOnlyWorkCommands: true }
      )
      if (!current || current.executionKind !== CommandKinds.SERVER) {
        throw commandNotAvailable()
      }

      if (name === THREAD_COMMAND) {
        await this.deps.eventService.createMessageInTransaction(
          client,
          {
            workspaceId,
            streamId,
            authorId: userId,
            authorType: AuthorTypes.USER,
            contentJson: parseMarkdown(args),
            contentMarkdown: args,
            metadata: { [MESSAGE_METADATA_REPLY_IN_THREAD_KEY]: "true" },
          },
          userId
        )
      }

      const event = await insertCommandDispatchedEvent(client, {
        workspaceId,
        streamId,
        userId,
        commandId,
        clientCommandId,
        eventId,
        name,
        args,
        conversationId,
        executionKind: CommandKinds.SERVER,
      })
      return { commandId, command: name, args, event }
    })
  }

  dispatchBotRuntime(params: CommandDispatchParams): Promise<ClaimedCommandDispatch> {
    const {
      workspaceId,
      userId,
      streamId,
      clientCommandId,
      conversationId,
      commandId,
      eventId,
      commandString,
      name,
      args,
    } = params
    return withTransaction(this.deps.pool, async (client) => {
      const [authority] = await resolveLockedStreamAuthorities(client, {
        workspaceId,
        streamIds: [streamId],
        principal: { kind: "user", userId },
      })
      const committedReplay = clientCommandId
        ? await findCommandDispatchReplay(client, { workspaceId, userId, streamId, clientCommandId })
        : null
      if (committedReplay) return committedReplay
      if (commandRequiresWritableAuthority(name)) assertViewerStreamWritable(authority.state)

      const replay = await claimOrReplayCommandDispatch(client, {
        workspaceId,
        userId,
        streamId,
        clientCommandId,
        commandId,
        eventId,
      })
      if (replay) return replay

      const current = await this.deps.commandAvailabilityService.resolveCommandInTransaction(
        client,
        {
          workspaceId,
          userId,
          streamId,
          name,
        },
        { includeReadOnlyWorkCommands: true }
      )
      if (!current || current.executionKind !== CommandKinds.BOT_RUNTIME) {
        throw commandNotAvailable()
      }
      const session = current.runtime.session ?? (await this.linkStarterSession(client, workspaceId, current.runtime))

      const commandMessage =
        name === "spawn"
          ? (
              await this.deps.eventService.createMessageInTransaction(
                client,
                {
                  workspaceId,
                  streamId,
                  authorId: userId,
                  authorType: AuthorTypes.USER,
                  contentJson: parseMarkdown(commandString),
                  contentMarkdown: commandString,
                  metadata: { [MESSAGE_METADATA_COMMAND_KEY]: name },
                },
                userId
              )
            ).message
          : null

      const event = await insertCommandDispatchedEvent(client, {
        workspaceId,
        streamId,
        userId,
        commandId,
        clientCommandId,
        eventId,
        name,
        args,
        conversationId,
        executionKind: CommandKinds.BOT_RUNTIME,
      })

      const metadata = buildRuntimeCommandInvocationMetadata({
        commandId,
        name,
        args,
      })
      const routing = resolveRuntimeInvocationRouting(name, current.runtime.runtimeKind)
      await this.deps.botRuntimeService.createInvocationInTransaction(client, {
        workspaceId,
        rootStreamId: current.runtime.rootStreamId,
        activeStreamId: current.runtime.activeStreamId,
        sourceMessageId: commandMessage?.id ?? commandId,
        responseStreamId: current.runtime.responseStreamId,
        actorId: current.runtime.botId,
        trigger: routing.trigger,
        requiredCapability: routing.requiredCapability,
        promptMarkdown: `/${name}${args ? ` ${args}` : ""}`,
        authorUserId: userId,
        targetInstanceId: session.instanceId,
        targetRuntimeSessionId: session.runtimeSessionId,
        metadata,
      })

      return { commandId, command: name, args, event }
    })
  }

  private async linkStarterSession(
    client: Querier,
    workspaceId: string,
    runtime: RuntimeCommandTarget
  ): Promise<{ instanceId: string; runtimeSessionId: string }> {
    const link = await this.deps.botRuntimeService.linkStarterSessionForCommandInTransaction(client, {
      workspaceId,
      rootStreamId: runtime.rootStreamId,
      botId: runtime.botId,
    })
    if (!link) throw commandNotAvailable()
    return { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId }
  }
}

function commandNotAvailable(): HttpError {
  return new HttpError("Command is no longer available", { status: 404, code: "COMMAND_NOT_AVAILABLE" })
}
