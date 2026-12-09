import { useState, useCallback, useEffect, useRef, useMemo, type RefObject, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { Editor } from "@tiptap/react"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import type { EmojiEntry } from "@threahq/types"
import {
  DESKTOP_GRID_COLUMNS,
  MAX_RECENTLY_USED_ROWS,
  filterForColonTrigger,
  pickRecentlyUsed,
  sortByDefaultOrder,
} from "@/lib/emoji-picker"
import type { SuggestionListRef } from "./suggestion-list"
import { EmojiGrid } from "./emoji-grid"
import { EmojiPluginKey } from "./emoji-extension"

interface EmojiSuggestionState {
  recent: EmojiEntry[]
  all: EmojiEntry[]
  clientRect: (() => DOMRect | null) | null
  command: ((item: EmojiEntry) => void) | null
}

export interface UseEmojiSuggestionConfig {
  emojis: EmojiEntry[]
  emojiWeights: Record<string, number>
}

export interface UseEmojiSuggestionResult {
  suggestionConfig: {
    items: (props: { query: string }) => EmojiEntry[]
    render: () => {
      onStart: (props: SuggestionProps<EmojiEntry>) => void
      onUpdate: (props: SuggestionProps<EmojiEntry>) => void
      onExit: (props: SuggestionProps<EmojiEntry>) => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
  renderEmojiGrid: () => ReactNode
  isActive: boolean
  close: () => void
}

export function useEmojiSuggestion(config: UseEmojiSuggestionConfig): UseEmojiSuggestionResult {
  const { emojis, emojiWeights } = config
  const [state, setState] = useState<EmojiSuggestionState | null>(null)
  const listRef = useRef<SuggestionListRef>(null)
  const editorRef = useRef<Editor | null>(null)

  const setPopupVisible = useCallback((editor: Editor, visible: boolean) => {
    const storage = (editor.storage as unknown as Record<string, Record<string, unknown>>).emoji
    if (storage) storage.popupVisible = visible
  }, [])

  const suggestionEnded = useCallback((editor: Editor) => {
    if (editor.isDestroyed) return true
    const pluginState = EmojiPluginKey.getState(editor.state) as { active?: boolean } | undefined
    return pluginState !== undefined && pluginState.active !== true
  }, [])

  const allSorted = useMemo(() => sortByDefaultOrder(emojis), [emojis])
  const recentBase = useMemo(
    () => pickRecentlyUsed(emojis, emojiWeights, DESKTOP_GRID_COLUMNS * MAX_RECENTLY_USED_ROWS),
    [emojis, emojiWeights]
  )

  const allSortedRef = useRef(allSorted)
  allSortedRef.current = allSorted
  const recentBaseRef = useRef(recentBase)
  recentBaseRef.current = recentBase

  const getSuggestionItems = useCallback(
    ({ query }: { query: string }) => filterForColonTrigger(allSortedRef.current, query),
    []
  )

  const computeSections = useCallback(
    (query: string, allFiltered: EmojiEntry[]) => ({
      recent: filterForColonTrigger(recentBaseRef.current, query, allSortedRef.current),
      all: allFiltered,
    }),
    []
  )

  const onStart = useCallback(
    (props: SuggestionProps<EmojiEntry>) => {
      editorRef.current = props.editor
      if (suggestionEnded(props.editor)) return
      setPopupVisible(props.editor, props.items.length > 0)
      const { recent, all } = computeSections(props.query, props.items)
      setState({
        recent,
        all,
        clientRect: props.clientRect ?? null,
        command: props.command,
      })
    },
    [setPopupVisible, computeSections, suggestionEnded]
  )

  const onUpdate = useCallback(
    (props: SuggestionProps<EmojiEntry>) => {
      if (suggestionEnded(props.editor)) return
      setPopupVisible(props.editor, props.items.length > 0)
      const { recent, all } = computeSections(props.query, props.items)
      setState({
        recent,
        all,
        clientRect: props.clientRect ?? null,
        command: props.command,
      })
    },
    [setPopupVisible, computeSections, suggestionEnded]
  )

  const onExit = useCallback(
    (props: SuggestionProps<EmojiEntry>) => {
      setPopupVisible(props.editor, false)
      setState(null)
    },
    [setPopupVisible]
  )

  const close = useCallback(() => {
    if (editorRef.current) setPopupVisible(editorRef.current, false)
    setState(null)
  }, [setPopupVisible])

  const isActive = state !== null
  useEffect(() => {
    if (!isActive) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[role="listbox"]')) return
      const editor = editorRef.current
      if (editor && !editor.isDestroyed && target && editor.view.dom.contains(target)) return
      close()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => document.removeEventListener("pointerdown", onPointerDown, true)
  }, [isActive, close])

  useEffect(() => {
    if (!isActive) return
    const editor = editorRef.current
    if (!editor) return
    if (suggestionEnded(editor)) {
      close()
      return
    }
    const dropWhenEnded = () => {
      if (suggestionEnded(editor)) close()
    }
    editor.on("transaction", dropWhenEnded)
    return () => {
      editor.off("transaction", dropWhenEnded)
    }
  }, [isActive, close, suggestionEnded])

  const onKeyDown = useCallback(
    (props: SuggestionKeyDownProps) => {
      if (props.event.key === "Escape") {
        props.event.preventDefault()
        if (editorRef.current) setPopupVisible(editorRef.current, false)
        setState(null)
        return true
      }
      return listRef.current?.onKeyDown(props.event) ?? false
    },
    [setPopupVisible]
  )

  const suggestionConfig = useMemo(
    () => ({
      items: getSuggestionItems,
      render: () => ({
        onStart,
        onUpdate,
        onExit,
        onKeyDown,
      }),
    }),
    [getSuggestionItems, onStart, onUpdate, onExit, onKeyDown]
  )

  const renderEmojiGrid = useCallback(() => {
    if (!state || !state.command) return null

    return createPortal(
      <EmojiGrid
        ref={listRef as RefObject<SuggestionListRef>}
        recent={state.recent}
        all={state.all}
        clientRect={state.clientRect}
        command={state.command}
      />,
      document.body
    )
  }, [state])

  return {
    suggestionConfig,
    renderEmojiGrid,
    isActive,
    close,
  }
}
