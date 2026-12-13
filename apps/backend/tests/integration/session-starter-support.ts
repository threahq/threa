import type { Request, Response } from "express"
import type { Pool } from "pg"
import { AuthorTypes } from "@threahq/types"
import { BotChannelService } from "../../src/features/api-keys"
import {
  BotRuntimeSessionLinkRepository,
  SESSION_STARTER_CAPABILITY,
  SUPERVISOR_HELD_CAPABILITY,
} from "../../src/features/bot-runtimes"
import { EventService } from "../../src/features/messaging"
import { createPublicApiHandlers, type PublicApiDeps } from "../../src/features/public-api/handlers"
import { StreamService } from "../../src/features/streams"
import { botRuntimeServiceFor, testContentJson } from "./setup"

export const STARTER = "starter-desk"
export const STARTER_CAPABILITIES = { [SUPERVISOR_HELD_CAPABILITY]: true, [SESSION_STARTER_CAPABILITY]: true }

export interface Scratchpad {
  workspace: string
  root: string
  owner: string
  bot: string
}

export interface Emitted {
  room: string
  event: string
  payload: unknown
}

type Handler = (req: Request, res: Response) => Promise<unknown>

export function sessionStarterHarness(pool: Pool) {
  const emitted: Emitted[] = []
  const io = {
    to: (room: string) => ({
      emit: (event: string, payload: unknown) => emitted.push({ room, event, payload }),
    }),
  } as unknown as PublicApiDeps["io"]
  const service = botRuntimeServiceFor(pool)
  const handlers = createPublicApiHandlers({
    pool,
    io,
    eventService: new EventService(pool),
    streamService: new StreamService(pool),
    botRuntimeService: service,
    botChannelService: new BotChannelService({ pool }),
    searchService: {} as PublicApiDeps["searchService"],
    memoExplorerService: {} as PublicApiDeps["memoExplorerService"],
    preparedRecall: {} as PublicApiDeps["preparedRecall"],
    attachmentService: {} as PublicApiDeps["attachmentService"],
    labelService: {} as PublicApiDeps["labelService"],
    labelAssignmentService: {} as PublicApiDeps["labelAssignmentService"],
  })

  async function call(
    handler: Handler,
    pad: Scratchpad,
    input: { body?: unknown; query?: Record<string, string> }
  ): Promise<unknown> {
    let payload: unknown
    const res = { locals: {} } as Response
    res.status = (() => res) as Response["status"]
    res.json = ((body: unknown) => {
      payload = body
      return res
    }) as Response["json"]
    await handler(
      {
        workspaceId: pad.workspace,
        botApiKey: { botId: pad.bot },
        body: input.body ?? {},
        query: input.query ?? {},
        params: {},
      } as unknown as Request,
      res
    )
    return payload
  }

  async function postPresence(
    pad: Scratchpad,
    body: {
      instanceId: string
      runtimeKind?: string
      runtimeSessionId?: string
      status?: string
      capabilities?: object
      e2eKeys?: { keyId: string; publicKey: string }[]
    }
  ) {
    await call(handlers.upsertBotRuntimePresence, pad, {
      body: { runtimeKind: "t3code", status: "available", acceptingInvocations: true, ...body },
    })
  }

  const postStarter = (
    pad: Scratchpad,
    instanceId = STARTER,
    capabilities: object = STARTER_CAPABILITIES,
    e2eKeys?: { keyId: string; publicKey: string }[]
  ) => postPresence(pad, { instanceId, capabilities, e2eKeys })

  async function sendMessage(pad: Scratchpad, text: string) {
    const { message } = await new EventService(pool).createMessageForPrincipalReturningConversation(
      { kind: "user", userId: pad.owner },
      {
        workspaceId: pad.workspace,
        streamId: pad.root,
        authorId: pad.owner,
        authorType: AuthorTypes.USER,
        contentJson: testContentJson(text),
        contentMarkdown: text,
      }
    )
    const notices = await service.reconcileInvocationSource({ workspaceId: pad.workspace, sourceMessageId: message.id })
    return { message, notices }
  }

  const activeRootLink = (pad: Scratchpad) =>
    BotRuntimeSessionLinkRepository.findActiveByStream(pool, {
      workspaceId: pad.workspace,
      botId: pad.bot,
      rootStreamId: pad.root,
      activeStreamId: pad.root,
    })

  async function invocations(pad: Scratchpad) {
    const { rows } = await pool.query<{
      source_message_id: string
      status: string
      cancellation_reason: string | null
      target_instance_id: string | null
      target_runtime_session_id: string | null
    }>(
      `SELECT source_message_id, status, cancellation_reason, target_instance_id, target_runtime_session_id
       FROM bot_invocations WHERE workspace_id = $1 ORDER BY created_at, id`,
      [pad.workspace]
    )
    return rows
  }

  return { service, handlers, emitted, call, postPresence, postStarter, sendMessage, activeRootLink, invocations }
}
