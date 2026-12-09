import { useState, useCallback, useEffect, useMemo, useRef, type RefObject, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { Editor } from "@tiptap/react"
import type { SuggestionProps, SuggestionKeyDownProps } from "@tiptap/suggestion"
import type { SuggestionListRef } from "./suggestion-list"

interface SuggestionState<T> {
  items: T[]
  query: string
  clientRect: (() => DOMRect | null) | null
  command: ((item: T) => void) | null
}

export interface UseSuggestionConfig<T> {
  extensionName: string
  getItems?: () => T[]
  filterItems?: (items: T[], query: string, editor?: Editor) => T[]
  searchItems?: (query: string) => Promise<T[]>
  rendersEmptyState?: boolean
  renderList: (props: {
    ref: RefObject<SuggestionListRef | null>
    items: T[]
    query: string
    clientRect: (() => DOMRect | null) | null
    command: (item: T) => void
  }) => ReactNode
}

export interface UseSuggestionResult<T> {
  suggestionConfig: {
    items: (props: { query: string }) => T[] | Promise<T[]>
    render: () => {
      onStart: (props: SuggestionProps<T>) => void
      onUpdate: (props: SuggestionProps<T>) => void
      onExit: (props: SuggestionProps<T>) => void
      onKeyDown: (props: SuggestionKeyDownProps) => boolean
    }
  }
  renderSuggestionList: () => ReactNode
  isActive: boolean
  close: () => void
}

export function useSuggestion<T>(config: UseSuggestionConfig<T>): UseSuggestionResult<T> {
  const { extensionName, getItems, filterItems, searchItems, rendersEmptyState, renderList } = config
  const [state, setState] = useState<SuggestionState<T> | null>(null)
  const listRef = useRef<SuggestionListRef>(null)
  const editorRef = useRef<Editor | null>(null)
  const latestQueryRef = useRef<string | null>(null)

  const getItemsRef = useRef(getItems)
  getItemsRef.current = getItems
  const filterItemsRef = useRef(filterItems)
  filterItemsRef.current = filterItems
  const searchItemsRef = useRef(searchItems)
  searchItemsRef.current = searchItems

  const setPopupVisible = useCallback(
    (editor: Editor, visible: boolean) => {
      const storage = (editor.storage as unknown as Record<string, Record<string, unknown>>)[extensionName]
      if (storage) storage.popupVisible = visible
    },
    [extensionName]
  )

  const getSuggestionItems = useCallback(
    ({ query, editor }: { query: string; editor?: Editor }): T[] | Promise<T[]> => {
      const search = searchItemsRef.current
      if (search) {
        latestQueryRef.current = query
        return search(query)
      }
      const items = getItemsRef.current?.() ?? []
      const filter = filterItemsRef.current
      return filter ? filter(items, query, editor) : items
    },
    []
  )

  const onStart = useCallback(
    (props: SuggestionProps<T>) => {
      editorRef.current = props.editor
      setPopupVisible(props.editor, rendersEmptyState || props.items.length > 0)
      setState({
        items: props.items,
        query: props.query,
        clientRect: props.clientRect ?? null,
        command: props.command,
      })
    },
    [setPopupVisible, rendersEmptyState]
  )

  const onUpdate = useCallback(
    (props: SuggestionProps<T>) => {
      if (searchItemsRef.current && props.query !== latestQueryRef.current) return
      setPopupVisible(props.editor, rendersEmptyState || props.items.length > 0)
      setState({
        items: props.items,
        query: props.query,
        clientRect: props.clientRect ?? null,
        command: props.command,
      })
    },
    [setPopupVisible, rendersEmptyState]
  )

  const onExit = useCallback(
    (props: SuggestionProps<T>) => {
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

  const renderSuggestionList = useCallback(() => {
    if (!state || !state.command) return null

    return createPortal(
      renderList({
        ref: listRef,
        items: state.items,
        query: state.query,
        clientRect: state.clientRect,
        command: state.command,
      }),
      document.body
    )
  }, [state, renderList])

  return {
    suggestionConfig,
    renderSuggestionList,
    isActive,
    close,
  }
}
