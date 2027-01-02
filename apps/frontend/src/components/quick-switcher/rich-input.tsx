import {
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useImperativeHandle,
  forwardRef,
  useMemo,
  useState,
} from "react"
import { useEditor, EditorContent } from "@tiptap/react"
import Document from "@tiptap/extension-document"
import StarterKit from "@tiptap/starter-kit"
import Placeholder from "@tiptap/extension-placeholder"
import { useChannelSuggestion } from "@/components/editor/triggers"
import { useSearchMentionSuggestion } from "@/components/editor/triggers/use-search-mention-suggestion"
import { useFilterTypeSuggestion } from "@/components/editor/triggers/use-filter-type-suggestion"
import { useDateFilterSuggestion } from "@/components/editor/triggers/use-date-filter-suggestion"
import { useFromFilterSuggestion } from "@/components/editor/triggers/use-from-filter-suggestion"
import { useWithFilterSuggestion } from "@/components/editor/triggers/use-with-filter-suggestion"
import { useInUserFilterSuggestion } from "@/components/editor/triggers/use-in-user-filter-suggestion"
import { useInChannelFilterSuggestion } from "@/components/editor/triggers/use-in-channel-filter-suggestion"
import { useStatusFilterSuggestion } from "@/components/editor/triggers/use-status-filter-suggestion"
import { FilterTypeExtension, type FilterTypeItem } from "@/components/editor/triggers/filter-type-extension"
import { DateFilterExtension } from "@/components/editor/triggers/date-filter-extension"
import { FromFilterExtension } from "@/components/editor/triggers/from-filter-extension"
import { WithFilterExtension } from "@/components/editor/triggers/with-filter-extension"
import { InUserFilterExtension } from "@/components/editor/triggers/in-user-filter-extension"
import { InChannelFilterExtension } from "@/components/editor/triggers/in-channel-filter-extension"
import { StatusFilterExtension } from "@/components/editor/triggers/status-filter-extension"
import { SearchMentionExtension } from "@/components/editor/triggers/search-mention-extension"
import { SearchChannelExtension } from "@/components/editor/triggers/search-channel-extension"
import { createEmittedValues } from "@/components/editor/emitted-values"
import { AndroidSpellcheckKeyboard } from "@/components/editor/android-spellcheck-keyboard"
import { cn, escapeHtml } from "@/lib/utils"

export type TriggerType =
  | "mention"
  | "channel"
  | "filterType"
  | "dateFilter"
  | "fromFilter"
  | "withFilter"
  | "inUserFilter"
  | "inChannelFilter"
  | "statusFilter"

export const SEARCH_FILTER_TRIGGERS: TriggerType[] = [
  "mention",
  "channel",
  "filterType",
  "dateFilter",
  "fromFilter",
  "withFilter",
  "inUserFilter",
  "inChannelFilter",
  "statusFilter",
]

export const COMMAND_TRIGGERS: TriggerType[] = []

export const STREAM_TRIGGERS: TriggerType[] = ["statusFilter", "filterType"]

export interface RichInputProps {
  value: string
  onChange: (value: string) => void
  onSubmit?: (event: KeyboardEvent) => void
  onPopoverActiveChange?: (active: boolean) => void
  triggers?: TriggerType[]
  filterTypeOptions?: FilterTypeItem[]
  placeholder?: string
  ariaLabel?: string
  className?: string
  editorClassName?: string
  autoFocus?: boolean
  disabled?: boolean
}

export interface RichInputRef {
  focus: () => void
  blur: () => void
  closePopovers: () => void
}

const SingleLineDocument = Document.extend({ content: "paragraph" })

export const RichInput = forwardRef<RichInputRef, RichInputProps>(function RichInput(
  {
    value,
    onChange,
    onSubmit,
    onPopoverActiveChange,
    triggers = [],
    filterTypeOptions,
    placeholder = "Type here...",
    ariaLabel = "Text input",
    className,
    editorClassName,
    autoFocus = false,
    disabled = false,
  },
  ref
) {
  const isInternalUpdate = useRef(false)
  const [emittedValues] = useState(() => createEmittedValues<string>())
  const isPopoverActiveRef = useRef(false)

  const hasTrigger = useCallback((type: TriggerType) => triggers.includes(type), [triggers])

  const {
    suggestionConfig: mentionConfig,
    renderMentionList,
    isActive: mentionActive,
    close: closeMention,
  } = useSearchMentionSuggestion()
  const {
    suggestionConfig: channelConfig,
    renderChannelList,
    isActive: channelActive,
    close: closeChannel,
  } = useChannelSuggestion()
  const {
    suggestionConfig: filterTypeConfig,
    renderFilterTypeList,
    isActive: filterTypeActive,
    close: closeFilterType,
  } = useFilterTypeSuggestion(filterTypeOptions)
  const {
    suggestionConfig: dateFilterConfig,
    renderDateFilterList,
    isActive: dateFilterActive,
    close: closeDateFilter,
  } = useDateFilterSuggestion()
  const {
    suggestionConfig: fromFilterConfig,
    renderFromFilterList,
    isActive: fromFilterActive,
    close: closeFromFilter,
  } = useFromFilterSuggestion()
  const {
    suggestionConfig: withFilterConfig,
    renderWithFilterList,
    isActive: withFilterActive,
    close: closeWithFilter,
  } = useWithFilterSuggestion()
  const {
    suggestionConfig: inUserFilterConfig,
    renderInUserFilterList,
    isActive: inUserFilterActive,
    close: closeInUserFilter,
  } = useInUserFilterSuggestion()
  const {
    suggestionConfig: inChannelFilterConfig,
    renderInChannelFilterList,
    isActive: inChannelFilterActive,
    close: closeInChannelFilter,
  } = useInChannelFilterSuggestion()
  const {
    suggestionConfig: statusFilterConfig,
    renderStatusFilterList,
    isActive: statusFilterActive,
    close: closeStatusFilter,
  } = useStatusFilterSuggestion()
  const isPopoverActive =
    (hasTrigger("mention") && mentionActive) ||
    (hasTrigger("channel") && channelActive) ||
    (hasTrigger("filterType") && filterTypeActive) ||
    (hasTrigger("dateFilter") && dateFilterActive) ||
    (hasTrigger("fromFilter") && fromFilterActive) ||
    (hasTrigger("withFilter") && withFilterActive) ||
    (hasTrigger("inUserFilter") && inUserFilterActive) ||
    (hasTrigger("inChannelFilter") && inChannelFilterActive) ||
    (hasTrigger("statusFilter") && statusFilterActive)
  isPopoverActiveRef.current = isPopoverActive

  useLayoutEffect(() => {
    onPopoverActiveChange?.(isPopoverActive)
  }, [isPopoverActive, onPopoverActiveChange])

  const extensions = useMemo(
    () => [
      SingleLineDocument,
      StarterKit.configure({
        document: false,
        heading: false,
        codeBlock: false,
        bold: false,
        italic: false,
        strike: false,
        code: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        horizontalRule: false,
        dropcursor: false,
        gapcursor: false,
        hardBreak: false,
        paragraph: {
          HTMLAttributes: {
            class: "m-0 p-0 whitespace-pre",
          },
        },
      }),
      Placeholder.configure({
        placeholder,
        emptyEditorClass: "is-editor-empty",
      }),
      SearchMentionExtension.configure({ suggestion: mentionConfig }),
      SearchChannelExtension.configure({ suggestion: channelConfig }),
      FilterTypeExtension.configure({ suggestion: filterTypeConfig }),
      DateFilterExtension.configure({ suggestion: dateFilterConfig }),
      FromFilterExtension.configure({ suggestion: fromFilterConfig }),
      WithFilterExtension.configure({ suggestion: withFilterConfig }),
      InUserFilterExtension.configure({ suggestion: inUserFilterConfig }),
      InChannelFilterExtension.configure({ suggestion: inChannelFilterConfig }),
      StatusFilterExtension.configure({ suggestion: statusFilterConfig }),
      AndroidSpellcheckKeyboard,
    ],
    [placeholder]
  )

  const editor = useEditor({
    extensions,
    content: value ? `<p>${escapeHtml(value)}</p>` : "",
    parseOptions: { preserveWhitespace: "full" },
    editable: !disabled,
    onUpdate: ({ editor }) => {
      if (isInternalUpdate.current) return
      const text = editor.getText()
      emittedValues.record(text)
      onChange(text)
    },
    editorProps: {
      attributes: {
        class: cn(
          "flex h-11 w-full rounded-control bg-transparent py-3 text-sm outline-hidden",
          "overflow-x-auto overflow-y-hidden scrollbar-none",
          "placeholder:text-muted-foreground",
          "disabled:cursor-not-allowed disabled:opacity-50",
          editorClassName
        ),
        "aria-label": ariaLabel,
      },
      handleKeyDown: (_view, event) => {
        if (event.key === "Enter" && !event.isComposing && !isPopoverActiveRef.current) {
          event.preventDefault()
          onSubmit?.(event)
          return true
        }
        return false
      },
    },
  })

  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    if (emittedValues.consumeEcho(value)) return
    if (value === editor.getText()) return

    isInternalUpdate.current = true
    editor.commands.setContent(value ? `<p>${escapeHtml(value)}</p>` : "", {
      parseOptions: { preserveWhitespace: "full" },
    })
    isInternalUpdate.current = false
  }, [value, editor, emittedValues])

  useEffect(() => {
    if (autoFocus && editor && !editor.isDestroyed) {
      editor.commands.focus("end")
    }
  }, [autoFocus, editor])

  const focus = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      editor.commands.focus("end")
    }
  }, [editor])

  const blur = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      editor.view.dom.blur()
    }
  }, [editor])

  const closePopovers = useCallback(() => {
    if (hasTrigger("mention")) closeMention()
    if (hasTrigger("channel")) closeChannel()
    if (hasTrigger("filterType")) closeFilterType()
    if (hasTrigger("dateFilter")) closeDateFilter()
    if (hasTrigger("fromFilter")) closeFromFilter()
    if (hasTrigger("withFilter")) closeWithFilter()
    if (hasTrigger("inUserFilter")) closeInUserFilter()
    if (hasTrigger("inChannelFilter")) closeInChannelFilter()
    if (hasTrigger("statusFilter")) closeStatusFilter()
  }, [
    hasTrigger,
    closeMention,
    closeChannel,
    closeFilterType,
    closeDateFilter,
    closeFromFilter,
    closeWithFilter,
    closeInUserFilter,
    closeInChannelFilter,
    closeStatusFilter,
  ])

  useImperativeHandle(ref, () => ({ focus, blur, closePopovers }), [focus, blur, closePopovers])

  return (
    <div className={cn("relative min-w-0 flex-1", className)}>
      <EditorContent editor={editor} />
      {hasTrigger("mention") && renderMentionList()}
      {hasTrigger("channel") && renderChannelList()}
      {hasTrigger("filterType") && renderFilterTypeList()}
      {hasTrigger("dateFilter") && renderDateFilterList()}
      {hasTrigger("fromFilter") && renderFromFilterList()}
      {hasTrigger("withFilter") && renderWithFilterList()}
      {hasTrigger("inUserFilter") && renderInUserFilterList()}
      {hasTrigger("inChannelFilter") && renderInChannelFilterList()}
      {hasTrigger("statusFilter") && renderStatusFilterList()}
    </div>
  )
})
