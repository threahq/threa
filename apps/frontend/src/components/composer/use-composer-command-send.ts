import { useCallback, useMemo } from "react"
import { toast } from "sonner"
import { ASIDE_COMMAND, type CommandInfo, type JSONContent } from "@threahq/types"
import { serializeToMarkdown } from "@threahq/prosemirror"
import {
  extractCommandNode,
  extractCommandFromRawText,
  extractEnqueueDirective,
  offersEnqueue,
  type EnqueueDirective,
} from "@/lib/commands"
import { useCommandDispatchQueue } from "@/hooks/use-command-dispatch-queue"
import { useCommandFailureRestore } from "@/hooks/use-command-failure-restore"
import { useOpenAside } from "@/hooks/use-open-aside"
import { useStreamCommands } from "@/hooks/use-stream-commands"

export interface ComposerCommandPlan {
  kind: "command"
  commandName: string
  clientActionId: string | null
  commandMarkdown: string
}

export type ComposerSendPlan = ComposerCommandPlan | EnqueueDirective | null

export const EMPTY_ENQUEUE_ERROR = "Write a message to go with /enqueue."
export const SCHEDULED_ENQUEUE_ERROR = "Scheduled messages can't use /enqueue."

export function useComposerCommandSend(workspaceId: string, streamId: string | undefined, conversationId?: string) {
  const availableCommands = useStreamCommands(workspaceId, streamId)
  const openAside = useOpenAside(workspaceId)
  const { queueCommand } = useCommandDispatchQueue(workspaceId, streamId ?? "", { publishToTimeline: !conversationId })
  const rememberDispatchedCommand = useCommandFailureRestore(workspaceId, streamId ?? "")

  const availableCommandByName = useMemo(() => {
    const map = new Map<string, CommandInfo>()
    for (const cmd of availableCommands) map.set(cmd.name.toLowerCase(), cmd)
    return map
  }, [availableCommands])

  const planSend = useCallback(
    (content: JSONContent): ComposerSendPlan => {
      const enqueue = extractEnqueueDirective(content, { typed: offersEnqueue(availableCommands) })
      if (enqueue) return enqueue

      const commandNode = extractCommandNode(content)
      const rawTextCommand = commandNode === null ? extractCommandFromRawText(content) : null
      const resolved =
        commandNode ?? (rawTextCommand ? (availableCommandByName.get(rawTextCommand.name) ?? null) : null)
      if (resolved === null) return null

      const commandName = commandNode?.name ?? rawTextCommand!.name
      return {
        kind: "command",
        commandName,
        clientActionId: commandNode?.clientActionId ?? resolved.clientActionId ?? null,
        commandMarkdown: rawTextCommand
          ? `/${commandName}${rawTextCommand.args ? ` ${rawTextCommand.args}` : ""}`
          : serializeToMarkdown(content).trim(),
      }
    },
    [availableCommandByName, availableCommands]
  )

  const dispatchCommand = useCallback(
    async (plan: ComposerCommandPlan, content: JSONContent | null) => {
      if (plan.clientActionId === ASIDE_COMMAND) {
        if (!streamId) return
        try {
          await openAside(
            conversationId
              ? { kind: "conversation", hostStreamId: streamId, conversationId }
              : { kind: "stream", hostStreamId: streamId }
          )
        } catch {}
        return
      }
      if (plan.clientActionId) {
        toast.error(`/${plan.commandName} isn't available any more.`)
        return
      }
      const optimisticEventId = await queueCommand({
        commandMarkdown: plan.commandMarkdown,
        commandName: plan.commandName,
        ...(conversationId && { conversationId }),
      })
      if (streamId && content) rememberDispatchedCommand(optimisticEventId, content)
    },
    [conversationId, queueCommand, openAside, rememberDispatchedCommand, streamId]
  )

  const canOpenAside = !!streamId && availableCommands.some((cmd) => cmd.clientActionId === ASIDE_COMMAND)
  const openAsideHere = useCallback(async () => {
    if (!streamId) return
    try {
      await openAside(
        conversationId
          ? { kind: "conversation", hostStreamId: streamId, conversationId }
          : { kind: "stream", hostStreamId: streamId }
      )
    } catch {}
  }, [conversationId, openAside, streamId])

  return { availableCommands, planSend, dispatchCommand, canOpenAside, openAsideHere }
}
