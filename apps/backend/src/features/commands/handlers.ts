import { z } from "zod"
import type { Request, Response } from "express"
import { serializeBigInt } from "@threahq/backend-common"
import { CommandKinds, ENQUEUE_COMMAND } from "@threahq/types"
import { commandId as generateCommandId, eventId as generateEventId } from "../../lib/id"
import { parseCommand } from "./registry"
import type { CommandAvailabilityService } from "./availability"
import type { CommandDispatchService } from "./dispatch-service"
import { THREAD_COMMAND } from "./thread-command"

const dispatchCommandSchema = z.object({
  command: z.string().min(1, "command is required"),
  streamId: z.string().min(1, "streamId is required"),
  clientCommandId: z.string().min(1).max(255).optional(),
  conversationId: z.string().min(1).optional(),
})

interface Dependencies {
  commandAvailabilityService: CommandAvailabilityService
  commandDispatchService: CommandDispatchService
}

export function createCommandHandlers({ commandAvailabilityService, commandDispatchService }: Dependencies) {
  return {
    /**
     * Dispatch a slash command.
     *
     * This validates the command against the stream-effective command list,
     * creates a command_dispatched event, and routes execution to either the
     * server command worker or a targeted bot-runtime invocation.
     */
    async dispatch(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const result = dispatchCommandSchema.safeParse(req.body)
      if (!result.success) {
        return res.status(400).json({
          success: false,
          error: "Validation failed",
          details: z.flattenError(result.error).fieldErrors,
        })
      }

      const { command: commandString, streamId, clientCommandId, conversationId } = result.data
      const parsed = parseCommand(commandString)
      if (!parsed) {
        return res.status(400).json({
          success: false,
          error: "Invalid command format. Commands must start with / followed by a name.",
        })
      }
      if (parsed.name === ENQUEUE_COMMAND) {
        return res.status(400).json({ success: false, error: "Enqueue is a send mode, not a command" })
      }

      if (clientCommandId) {
        const replay = await commandDispatchService.findReplay({ workspaceId, userId, streamId, clientCommandId })
        if (replay) {
          return res.status(202).json({
            success: true,
            ...replay,
            event: serializeBigInt(replay.event),
          })
        }
      }

      const resolved = await commandAvailabilityService.resolveCommandForDispatch({
        workspaceId,
        userId,
        streamId,
        name: parsed.name,
      })

      if (!resolved) {
        const availableCommands = await commandAvailabilityService.listStreamCommands({ workspaceId, userId, streamId })
        return res.status(404).json({
          success: false,
          error: `Unknown command: ${parsed.name}`,
          availableCommands: availableCommands.map((command) => command.name),
        })
      }

      if (parsed.name === THREAD_COMMAND && !parsed.args.trim()) {
        return res.status(400).json({ success: false, error: "Usage: /thread <message>" })
      }

      if (resolved.executionKind === CommandKinds.CLIENT_ACTION) {
        return res.status(400).json({
          success: false,
          error: "Client-action commands cannot be dispatched to the server",
        })
      }

      const dispatchParams = {
        workspaceId,
        userId,
        streamId,
        clientCommandId,
        conversationId,
        commandId: generateCommandId(),
        eventId: generateEventId(),
        commandString,
        name: parsed.name,
        args: parsed.args,
      }
      const dispatch =
        resolved.executionKind === CommandKinds.SERVER
          ? await commandDispatchService.dispatchServer(dispatchParams)
          : await commandDispatchService.dispatchBotRuntime(dispatchParams)

      res.status(202).json({
        success: true,
        ...dispatch,
        event: serializeBigInt(dispatch.event),
      })
    },

    /**
     * List workspace-level fallback commands with their metadata.
     */
    list(_req: Request, res: Response) {
      res.json({ commands: commandAvailabilityService.listWorkspaceCommands() })
    },

    /**
     * List the commands available in a specific stream — the workspace set plus
     * any session-control commands the stream's linked runtime advertises. This
     * is what the composer's slash menu renders.
     */
    async listForStream(req: Request, res: Response) {
      const commands = await commandAvailabilityService.listStreamCommands({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        streamId: req.params.streamId!,
      })
      res.json({ commands })
    },
  }
}
