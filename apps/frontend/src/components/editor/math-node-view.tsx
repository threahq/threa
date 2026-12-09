import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react"
import katex from "katex"
import "katex/dist/katex.min.css"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { KATEX_OPTIONS } from "@/lib/markdown/katex-options"
import { cn } from "@/lib/utils"
import type { MathAttrs, MathCaretSide, MathExitSide } from "./math-extension"

export function MathNodeView({ node, editor, getPos, decorations }: NodeViewProps) {
  const attrs = node.attrs as MathAttrs
  const editingDecoration = decorations.find((decoration) => decoration.spec?.mathEditing === true)
  const editing = editingDecoration !== undefined
  const caret: MathCaretSide = editingDecoration?.spec?.mathCaret === "start" ? "start" : "end"

  const [draft, setDraft] = useState(attrs.tex)
  const [display, setDisplay] = useState(attrs.display)
  const field = useRef<HTMLTextAreaElement>(null)
  const committed = useRef(false)
  const opened = useRef(attrs)
  opened.current = attrs

  useLayoutEffect(() => {
    if (!editing) return
    setDraft(opened.current.tex)
    setDisplay(opened.current.display)
    committed.current = false
    const claim = () => {
      const input = field.current
      if (!input) return
      const offset = caret === "start" ? 0 : input.value.length
      input.focus()
      input.setSelectionRange(offset, offset)
    }
    claim()
    const frame = requestAnimationFrame(claim)
    return () => cancelAnimationFrame(frame)
  }, [editing, caret])

  const commit = useCallback(
    (tex: string, asDisplay: boolean, exit: MathExitSide, refocus: boolean) => {
      if (committed.current) return
      const pos = getPos()
      if (pos === undefined) return
      committed.current = true
      editor.commands.commitMath(pos, { tex, display: asDisplay }, exit)
      if (refocus) editor.commands.focus()
    },
    [editor, getPos]
  )

  const write = useCallback(
    (tex: string, asDisplay: boolean) => {
      setDraft(tex)
      setDisplay(asDisplay)
      const pos = getPos()
      if (pos !== undefined) editor.commands.setMathDraft(pos, { tex, display: asDisplay })
    },
    [editor, getPos]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing) return
      const input = event.currentTarget
      const collapsed = input.selectionStart === input.selectionEnd
      const atStart = collapsed && input.selectionStart === 0
      const atEnd = collapsed && input.selectionEnd === draft.length

      if (event.key === "Enter" && !event.shiftKey) {
        const finishing = !display || (atEnd && /(?:^|\n)[ \t]*$/.test(draft))
        if (!finishing) return
        event.preventDefault()
        commit(draft, display, "after", true)
        return
      }
      if (event.key === "Enter" && event.shiftKey) {
        write(draft, true)
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        commit(draft, display, "after", true)
        return
      }
      if (event.key === "Backspace" && draft === "") {
        event.preventDefault()
        commit("", display, "after", true)
        return
      }
      const onFirstLine = !draft.slice(0, input.selectionStart).includes("\n")
      const onLastLine = !draft.slice(input.selectionEnd).includes("\n")
      if ((event.key === "ArrowLeft" && atStart) || (event.key === "ArrowUp" && onFirstLine)) {
        event.preventDefault()
        commit(draft, display, "before", true)
        return
      }
      if ((event.key === "ArrowRight" && atEnd) || (event.key === "ArrowDown" && onLastLine)) {
        event.preventDefault()
        commit(draft, display, "after", true)
      }
    },
    [commit, write, draft, display]
  )

  const tex = editing ? draft : attrs.tex
  const drawn = editing ? display : attrs.display
  const html = useMemo(
    () => (tex.trim() ? katex.renderToString(tex, { ...KATEX_OPTIONS, displayMode: drawn }) : ""),
    [tex, drawn]
  )

  const lines = draft.split("\n")
  const columns = Math.max(8, ...lines.map((line) => line.length + 1))
  const multiline = draft.includes("\n")

  return (
    <NodeViewWrapper
      as="span"
      contentEditable={false}
      suppressContentEditableWarning
      data-type="math"
      data-display={drawn ? "true" : "false"}
      className={cn("math-node", drawn && "math-node-display", editing && "math-node-editing")}
    >
      {editing ? (
        <Popover open={!display}>
          <PopoverAnchor asChild>
            <span className="math-card">
              <textarea
                ref={field}
                className="math-field"
                aria-label="Equation TeX"
                placeholder="TeX"
                wrap="off"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                rows={lines.length}
                style={display ? undefined : { width: `${columns}ch` }}
                value={draft}
                onChange={(event) => write(event.target.value, display)}
                onKeyDown={onKeyDown}
                onBlur={() => commit(draft, display, "after", false)}
              />
              {display ? (
                <span className="math-card-preview" onMouseDown={(event) => event.preventDefault()}>
                  <span className="math-preview-drawn" dangerouslySetInnerHTML={{ __html: html }} />
                  <MathDisplayToggle display disabled={multiline} onToggle={() => write(draft, false)} />
                </span>
              ) : null}
            </span>
          </PopoverAnchor>
          <PopoverContent
            side="top"
            align="start"
            className="math-preview"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
          >
            <span className="math-preview-drawn" dangerouslySetInnerHTML={{ __html: html }} />
            <MathDisplayToggle display={false} onToggle={() => write(draft, true)} />
          </PopoverContent>
        </Popover>
      ) : (
        <MathEquation html={html} onOpen={() => editor.commands.openMathEditor(getPos() ?? 0)} />
      )}
    </NodeViewWrapper>
  )
}

function MathDisplayToggle({
  display,
  disabled,
  onToggle,
}: {
  display: boolean
  disabled?: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="math-display-toggle"
      disabled={disabled}
      aria-label={display ? "Make this an inline equation" : "Make this a display equation"}
      aria-pressed={display}
      onClick={onToggle}
    >
      Block
    </button>
  )
}

function MathEquation({ html, onOpen }: { html: string; onOpen: () => void }) {
  return (
    <span
      className="math-drawn"
      role="button"
      tabIndex={-1}
      aria-label="Edit equation"
      onMouseDown={(event) => {
        event.preventDefault()
        onOpen()
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
