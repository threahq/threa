import { useCallback, useSyncExternalStore } from "react"
import type { Editor } from "@tiptap/core"
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react"
import { Check, ChevronDown, Code } from "@/components/icons"
import { CODE_LANGUAGES_BY_LABEL, formatCodeLanguage, normalizeCodeLanguage } from "@threahq/types"
import { SearchableSelect } from "@/components/ui/searchable-select"
import { cn } from "@/lib/utils"

type CodeLanguageOption = (typeof CODE_LANGUAGES_BY_LABEL)[number]

const CHIP_CLASS =
  "inline-flex items-center gap-1 rounded-inline px-1 py-0.5 text-[11px] font-medium leading-none text-muted-foreground"

function useEditorEditable(editor: Editor): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      editor.on("update", onChange)
      return () => {
        editor.off("update", onChange)
      }
    },
    [editor]
  )
  return useSyncExternalStore(subscribe, () => editor.isEditable)
}

export function CodeBlockView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const languageId = normalizeCodeLanguage(node.attrs.language as string | null)
  const label = formatCodeLanguage(languageId)
  const editable = useEditorEditable(editor)
  const selected = CODE_LANGUAGES_BY_LABEL.find((language) => language.id === languageId) ?? null

  const focusCode = () => {
    const pos = getPos()
    if (pos === undefined) return
    const blockEnd = pos + node.nodeSize
    const { from } = editor.state.selection
    const caretInBlock = from > pos && from < blockEnd
    editor.commands.focus(caretInBlock ? null : blockEnd - 1)
  }

  const pickLanguage = (language: CodeLanguageOption) => {
    updateAttributes({ language: language.id })
    focusCode()
  }

  const returnFocusToCode = (event: Event) => {
    event.preventDefault()
    if (document.activeElement && document.activeElement !== document.body) return
    focusCode()
  }

  const chipContent = (
    <>
      <Code className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </>
  )

  return (
    <NodeViewWrapper data-language={languageId}>
      <pre>
        <span
          contentEditable={false}
          className="-ml-1 -mt-1 mb-1.5 flex select-none"
          onClick={(event) => event.stopPropagation()}
        >
          {editable ? (
            <SearchableSelect<CodeLanguageOption>
              items={CODE_LANGUAGES_BY_LABEL}
              value={selected}
              onChange={pickLanguage}
              getKey={(language) => language.id}
              getKeywords={(language) => [language.label, language.id, ...language.aliases]}
              renderItem={(language, isSelected) => (
                <>
                  <Check className={cn("mr-2 h-4 w-4", isSelected ? "opacity-100" : "opacity-0")} />
                  {language.label}
                </>
              )}
              searchPlaceholder="Search languages"
              emptyMessage="No language found."
              contentClassName="min-w-56"
              onCloseAutoFocus={returnFocusToCode}
              trigger={
                <button
                  type="button"
                  aria-label={`Code language: ${label}`}
                  className={cn(
                    CHIP_CLASS,
                    "relative hover:bg-background/70 hover:text-foreground",
                    "after:absolute after:-inset-x-1.5 after:-top-[18px] after:-bottom-1.5"
                  )}
                >
                  {chipContent}
                  <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                </button>
              }
            />
          ) : (
            <span className={CHIP_CLASS}>{chipContent}</span>
          )}
        </span>
        <NodeViewContent<"code"> as="code" className="shiki" />
      </pre>
    </NodeViewWrapper>
  )
}
