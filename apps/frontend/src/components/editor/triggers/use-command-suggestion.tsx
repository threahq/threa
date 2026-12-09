import { useCallback, useMemo, useRef } from "react"
import { useParams } from "react-router-dom"
import type { Editor } from "@tiptap/react"
import { ASIDE_COMMAND, ENQUEUE_COMMAND } from "@threahq/types"
import type { CommandItem } from "./types"
import { CommandList } from "./command-list"
import {
  MEMO_SEARCH_SLASH_ACTION,
  DOC_SEARCH_SLASH_ACTION,
  DOC_CREATE_SLASH_ACTION,
  GIPHY_SLASH_ACTION,
  SNIPPET_SLASH_ACTION,
  ATTACHMENT_SLASH_ACTION,
} from "./command-extension"
import { rankMatches } from "@/lib/match-score"
import { useStreamCommands } from "@/hooks/use-stream-commands"
import { useSuggestion } from "./use-suggestion"
import { pickableArgs } from "./use-command-arg-picker"
import { argNames } from "@/lib/markdown/command-list-context"

function slashOpensMessage(editor: Editor | undefined, query: string): boolean {
  if (!editor) return true
  const { $from } = editor.state.selection
  return $from.index(0) === 0 && $from.parentOffset === query.length + 1
}

function namesAFlagArgument(items: CommandItem[], query: string, editor: Editor | undefined): boolean {
  const chip = editor?.state.doc.firstChild?.firstChild
  if (chip?.type.name !== "slashCommand") return false
  const open = items.find((item) => item.name === chip.attrs.name)
  const typed = query.toLowerCase()
  return (open?.args ?? []).some((arg) => arg.name.startsWith("/") && arg.name.slice(1).toLowerCase().startsWith(typed))
}

export function filterCommands(items: CommandItem[], query: string, editor?: Editor): CommandItem[] {
  if (namesAFlagArgument(items, query, editor)) return []
  const opensMessage = slashOpensMessage(editor, query)
  const placed = items.filter((item) => item.placement === "inline" || opensMessage)
  return rankMatches(placed, query, (item) => ({ labels: [item.name], keywords: [item.description] }))
}

const MEMO_SLASH_ITEM: CommandItem = {
  name: "memos",
  description: "Search and embed a memo",
  clientActionId: MEMO_SEARCH_SLASH_ACTION,
  placement: "inline",
}

const DOC_SLASH_ITEM: CommandItem = {
  name: "docs",
  description: "Link a doc",
  clientActionId: DOC_SEARCH_SLASH_ACTION,
  placement: "inline",
}

const DOC_CREATE_SLASH_ITEM: CommandItem = {
  name: "doc",
  description: "New doc",
  clientActionId: DOC_CREATE_SLASH_ACTION,
  placement: "inline",
}

const GIPHY_SLASH_ITEM: CommandItem = {
  name: "giphy",
  description: "Search and attach a GIF",
  clientActionId: GIPHY_SLASH_ACTION,
  placement: "inline",
}

const SNIPPET_SLASH_ITEM: CommandItem = {
  name: "snippet",
  description: "Attach a block of text or code",
  clientActionId: SNIPPET_SLASH_ACTION,
  placement: "inline",
}

const ATTACHMENT_SLASH_ITEM: CommandItem = {
  name: "attachment",
  description: "Place an attached file at the cursor",
  clientActionId: ATTACHMENT_SLASH_ACTION,
  placement: "inline",
}

export function useCommandSuggestion({
  includeMemoSearch = false,
  includeDocSearch = false,
  includeDocCreate = false,
  includeGiphy = false,
  includeSnippet = false,
  includeAttachment = false,
  onOpenGiphy,
  onOpenSnippet,
  onOpenAttachment,
  commandStreamId,
  includeStreamCommands = true,
}: {
  includeMemoSearch?: boolean
  includeDocSearch?: boolean
  includeDocCreate?: boolean
  includeGiphy?: boolean
  includeSnippet?: boolean
  includeAttachment?: boolean
  onOpenGiphy?: () => void
  onOpenSnippet?: () => void
  onOpenAttachment?: () => void
  commandStreamId?: string | null
  includeStreamCommands?: boolean
} = {}) {
  const { workspaceId, streamId: routeStreamId } = useParams<{ workspaceId: string; streamId: string }>()
  const streamId = commandStreamId !== undefined ? (commandStreamId ?? undefined) : routeStreamId
  const onOpenGiphyRef = useRef(onOpenGiphy)
  onOpenGiphyRef.current = onOpenGiphy
  const onOpenSnippetRef = useRef(onOpenSnippet)
  onOpenSnippetRef.current = onOpenSnippet
  const onOpenAttachmentRef = useRef(onOpenAttachment)
  onOpenAttachmentRef.current = onOpenAttachment
  const streamCommands = useStreamCommands(workspaceId, streamId)
  const effectiveCommands = includeStreamCommands ? streamCommands : []

  const commands = useMemo<CommandItem[]>(() => {
    const serverCommands = effectiveCommands
      .filter((cmd) => {
        if (cmd.clientActionId === ASIDE_COMMAND) return !!streamId
        return true
      })
      .map((cmd) => ({
        name: cmd.name,
        description: cmd.description,
        kind: cmd.kind,
        scope: cmd.scope,
        args: cmd.args,
        clientActionId: cmd.clientActionId,
        ...(cmd.name === ENQUEUE_COMMAND && { placement: "inline" as const }),
      }))
    return [
      ...(includeMemoSearch ? [MEMO_SLASH_ITEM] : []),
      ...(includeDocSearch ? [DOC_SLASH_ITEM] : []),
      ...(includeDocCreate ? [DOC_CREATE_SLASH_ITEM] : []),
      ...(includeGiphy ? [GIPHY_SLASH_ITEM] : []),
      ...(includeSnippet ? [SNIPPET_SLASH_ITEM] : []),
      ...(includeAttachment ? [ATTACHMENT_SLASH_ITEM] : []),
      ...serverCommands,
    ]
  }, [
    effectiveCommands,
    streamId,
    includeMemoSearch,
    includeDocSearch,
    includeDocCreate,
    includeGiphy,
    includeSnippet,
    includeAttachment,
  ])

  const renderList = useCallback(
    (props: {
      ref: React.RefObject<{ onKeyDown: (event: KeyboardEvent) => boolean } | null>
      items: CommandItem[]
      clientRect: (() => DOMRect | null) | null
      command: (item: CommandItem) => void
    }) => {
      const command = (item: CommandItem) => {
        props.command(item)
        if (item.clientActionId === GIPHY_SLASH_ACTION) onOpenGiphyRef.current?.()
        if (item.clientActionId === SNIPPET_SLASH_ACTION) onOpenSnippetRef.current?.()
        if (item.clientActionId === ATTACHMENT_SLASH_ACTION) onOpenAttachmentRef.current?.()
      }
      return <CommandList ref={props.ref} items={props.items} clientRect={props.clientRect} command={command} />
    },
    []
  )

  const { suggestionConfig, renderSuggestionList, isActive } = useSuggestion<CommandItem>({
    extensionName: "slashCommand",
    getItems: () => commands,
    filterItems: filterCommands,
    renderList,
  })

  const isKnownCommand = useCallback(
    (name: string) => {
      const lower = name.toLowerCase()
      return commands.some((cmd) => cmd.name.toLowerCase() === lower)
    },
    [commands]
  )

  const commandsRef = useRef(commands)
  commandsRef.current = commands
  const pickableArgsFor = useCallback((name: string) => {
    const item = commandsRef.current.find((cmd) => cmd.name === name)
    return item ? pickableArgs(item) : null
  }, [])

  const commandArgsFor = useCallback((name: string) => {
    const item = commandsRef.current.find((cmd) => cmd.name === name)
    return item ? argNames(item.args) : null
  }, [])

  return {
    suggestionConfig,
    renderCommandList: renderSuggestionList,
    isActive,
    isKnownCommand,
    pickableArgsFor,
    commandArgsFor,
  }
}
