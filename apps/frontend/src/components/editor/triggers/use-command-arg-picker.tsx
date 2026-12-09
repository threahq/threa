import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react"
import { createPortal } from "react-dom"
import type { Editor } from "@tiptap/react"
import type { CommandArgumentInfo, CommandArgumentSuggestion } from "@threahq/types"
import { rankMatches } from "@/lib/match-score"
import { CommandArgPicker } from "./command-arg-picker"
import type { CommandItem } from "./types"
import type { SuggestionListRef } from "./suggestion-list"

export function pickableArgs(item: CommandItem): CommandArgumentInfo[] | null {
  if (item.clientActionId) return null
  if (!item.args?.some((arg) => (arg.suggestions?.length ?? 0) > 0)) return null
  return item.args
}

function isFlagArg(arg: CommandArgumentInfo): boolean {
  return arg.name.startsWith("/") || arg.name.startsWith("-")
}

export interface ActiveArg {
  arg: CommandArgumentInfo
  query: string
}

function flagArgs(
  args: readonly CommandArgumentInfo[],
  chosen: CommandArgumentSuggestion | undefined
): CommandArgumentInfo[] {
  const merged = new Map<string, CommandArgumentInfo>()
  for (const arg of args) if (isFlagArg(arg)) merged.set(arg.name, arg)
  for (const arg of chosen?.args ?? []) if (isFlagArg(arg)) merged.set(arg.name, arg)
  return [...merged.values()].filter((arg) => (arg.suggestions?.length ?? 0) > 0)
}

const FLAG_CHOICE_ARG = "/"

function flagChoice(flags: CommandArgumentInfo[], used: ReadonlySet<string>, query: string): ActiveArg | null {
  const remaining = flags.filter((flag) => !used.has(flag.name))
  if (remaining.length === 0) return null
  return {
    arg: {
      name: FLAG_CHOICE_ARG,
      suggestions: remaining.map((flag) => ({
        value: flag.name,
        ...(flag.description ? { description: flag.description } : {}),
      })),
    },
    query,
  }
}

export function resolveActiveArg(args: readonly CommandArgumentInfo[], text: string): ActiveArg | null {
  const positional = args.find((arg) => !isFlagArg(arg) && (arg.suggestions?.length ?? 0) > 0)
  const words = text.split(/\s+/)
  const trailingSpace = text.length > 0 && /\s$/.test(text)
  const query = trailingSpace ? "" : (words[words.length - 1] ?? "")
  const completed = (trailingSpace ? words : words.slice(0, -1)).filter(Boolean)
  if (completed.length === 0) return positional ? { arg: positional, query } : null
  const chosen = positional?.suggestions?.find((suggestion) => suggestion.value === completed[0])
  const flags = flagArgs(args, chosen)
  const used = new Set<string>()
  let awaitingValue: CommandArgumentInfo | undefined
  let freeText = false
  for (const token of chosen ? completed.slice(1) : completed) {
    if (awaitingValue) {
      awaitingValue = undefined
      continue
    }
    const flag = flags.find((arg) => arg.name === token)
    if (!flag) {
      freeText = true
      continue
    }
    used.add(flag.name)
    awaitingValue = flag
  }
  if (awaitingValue) return { arg: awaitingValue, query }
  const offersFlags = query.startsWith("/") || (!freeText && query === "")
  return offersFlags ? flagChoice(flags, used, query) : null
}

export function defersSelection(active: ActiveArg): boolean {
  return !active.arg.required && active.query.trim() === ""
}

export function filterArgSuggestions(
  suggestions: readonly CommandArgumentSuggestion[],
  query: string
): CommandArgumentSuggestion[] {
  return rankMatches(suggestions, query.trim(), (s) => ({
    labels: [s.label ?? s.value, s.value],
    keywords: [s.description ?? ""],
  }))
}

interface ArgSession {
  args: readonly CommandArgumentInfo[]
  anchorPos: number
  text: string
}

export function resolveArgSession(
  editor: Editor | null,
  pickableArgsFor: (name: string) => readonly CommandArgumentInfo[] | null
): ArgSession | null {
  if (!editor || editor.isDestroyed || !editor.isFocused) return null
  const block = editor.state.doc.firstChild
  const chip = block?.firstChild
  if (!block || !chip || chip.type.name !== "slashCommand") return null
  const args = pickableArgsFor(String(chip.attrs.name ?? ""))
  if (!args) return null
  const anchorPos = 1 + chip.nodeSize
  const { $from, from } = editor.state.selection
  if ($from.index(0) !== 0 || from < anchorPos) return null
  const text = editor.state.doc.textBetween(anchorPos, from, "\n", "")
  return text.includes("\n") ? null : { args, anchorPos, text }
}

function posClientRect(editor: Editor | null, pos: number): DOMRect | null {
  if (!editor || editor.isDestroyed) return null
  try {
    const coords = editor.view.coordsAtPos(pos)
    return new DOMRect(coords.left, coords.top, 0, coords.bottom - coords.top)
  } catch {
    return null
  }
}

export interface UseCommandArgPickerResult {
  renderArgPicker: () => React.ReactNode
  handleArgPickerKeyDown: (event: KeyboardEvent) => boolean
}

export function useCommandArgPicker(
  editorRef: RefObject<Editor | null>,
  pickableArgsFor: (name: string) => readonly CommandArgumentInfo[] | null
): UseCommandArgPickerResult {
  const [, bump] = useReducer((tick: number) => tick + 1, 0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const listRef = useRef<SuggestionListRef>(null)
  const editor = editorRef.current

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.on("update", bump)
    editor.on("selectionUpdate", bump)
    editor.on("focus", bump)
    editor.on("blur", bump)
    return () => {
      editor.off("update", bump)
      editor.off("selectionUpdate", bump)
      editor.off("focus", bump)
      editor.off("blur", bump)
    }
  }, [editor])

  const session = resolveArgSession(editor, pickableArgsFor)
  const resolved = session ? resolveActiveArg(session.args, session.text) : null
  const active = resolved && resolved.arg.name !== dismissed ? resolved : null

  useEffect(() => {
    if (dismissed !== null && resolved?.arg.name !== dismissed) setDismissed(null)
  }, [dismissed, resolved?.arg.name])

  const select = useCallback(
    (value: string, query: string, anchorPos: number) => {
      const ed = editorRef.current
      if (!ed || ed.isDestroyed) return
      const caret = ed.state.selection.from
      const from = Math.max(anchorPos, caret - query.length)
      ed.chain().focus().deleteRange({ from, to: caret }).insertContent(`${value} `).run()
    },
    [editorRef]
  )

  useEffect(() => {
    if (!active) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[role="listbox"]')) return
      setDismissed(active.arg.name)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => document.removeEventListener("pointerdown", onPointerDown, true)
  }, [active])

  const items = useMemo(
    () => (active ? filterArgSuggestions(active.arg.suggestions ?? [], active.query) : []),
    [active]
  )

  const handleArgPickerKeyDown = (event: KeyboardEvent): boolean => {
    if (!active || items.length === 0) return false
    if (event.key === "Escape") {
      setDismissed(active.arg.name)
      return true
    }
    return listRef.current?.onKeyDown(event) ?? false
  }

  const renderArgPicker = useCallback(() => {
    if (!session || !active) return null
    return createPortal(
      <CommandArgPicker
        ref={listRef}
        items={items}
        clientRect={() => posClientRect(editorRef.current, session.anchorPos)}
        command={(suggestion) => select(suggestion.value, active.query, session.anchorPos)}
        deferSelection={defersSelection(active)}
        query={active.query}
      />,
      document.body
    )
  }, [session, active, items, select, editorRef])

  return { renderArgPicker, handleArgPickerKeyDown }
}
