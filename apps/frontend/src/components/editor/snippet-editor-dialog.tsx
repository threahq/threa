import { useEffect, useRef, useState } from "react"
import { FileCodeCorner } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { MetaLine } from "@/components/ui/meta-line"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import {
  SNIPPET_FALLBACK_FILENAME,
  SNIPPET_FORMAT_OPTIONS,
  snippetFormatByKey,
  snippetFormatForFilename,
  withSnippetFormatExtension,
} from "./snippet-paste"

interface SnippetEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialText: string
  defaultFilename: string
  onSave: (args: { text: string; filename: string }) => void
}

export function SnippetEditorDialog({
  open,
  onOpenChange,
  initialText,
  defaultFilename,
  onSave,
}: SnippetEditorDialogProps) {
  const [text, setText] = useState(initialText)
  const [filename, setFilename] = useState(defaultFilename)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setText(initialText)
      setFilename(defaultFilename)
      const raf = requestAnimationFrame(() => textareaRef.current?.focus())
      wasOpenRef.current = true
      return () => cancelAnimationFrame(raf)
    }
    if (!open) wasOpenRef.current = false
  }, [open, initialText, defaultFilename])

  const trimmedFilename = filename.trim()
  const canSave = text.length > 0 && trimmedFilename.length > 0
  const format = snippetFormatForFilename(trimmedFilename || SNIPPET_FALLBACK_FILENAME)

  const handleSave = () => {
    if (!canSave) return
    onSave({ text, filename: trimmedFilename })
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault()
      handleSave()
    }
  }

  const charCount = text.length
  const lineCount = text ? (text.match(/\n/g)?.length ?? 0) + 1 : 0

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} disableSnapPoints>
      <ResponsiveDialogContent
        desktopClassName="max-w-[760px] gap-0 p-0 overflow-hidden"
        drawerClassName="flex max-h-[92dvh] flex-col gap-0 p-0 overflow-hidden"
      >
        <div className="px-4 sm:px-6 pt-4 sm:pt-6 pb-4">
          <ResponsiveDialogHeader>
            <div className="flex items-center gap-2.5">
              <div className="flex items-center justify-center h-9 w-9 rounded-control bg-primary/10">
                <FileCodeCorner className="h-4.5 w-4.5 text-primary" />
              </div>
              <div>
                <ResponsiveDialogTitle className="text-base">Add as snippet</ResponsiveDialogTitle>
                <ResponsiveDialogDescription className="text-xs mt-0.5">
                  Attach a block of text or code as a file you can edit before sending.
                </ResponsiveDialogDescription>
              </div>
            </div>
          </ResponsiveDialogHeader>
        </div>

        <div className="border-t border-border" />

        <div className="flex-1 min-h-0 flex flex-col gap-3 px-4 sm:px-6 py-4 overflow-y-auto">
          <div className="flex items-center gap-2">
            <Input
              aria-label="Snippet filename"
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              placeholder={SNIPPET_FALLBACK_FILENAME}
              className="flex-1 text-sm font-mono"
            />
            <Select
              value={format.key}
              onValueChange={(key) =>
                setFilename(
                  withSnippetFormatExtension(trimmedFilename || SNIPPET_FALLBACK_FILENAME, snippetFormatByKey(key))
                )
              }
            >
              <SelectTrigger aria-label="Snippet format" className="h-10 w-auto min-w-[7.5rem] shrink-0 font-normal">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SNIPPET_FORMAT_OPTIONS.map((option) => (
                  <SelectItem key={option.key} value={option.key}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Textarea
            ref={textareaRef}
            aria-label="Snippet contents"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="flex-1 min-h-[280px] sm:min-h-[360px] resize-none font-mono text-xs leading-relaxed whitespace-pre overflow-auto"
          />
        </div>

        <div className="border-t border-border px-4 sm:px-6 pt-4 pb-[max(16px,env(safe-area-inset-bottom))] flex items-center justify-between gap-3 bg-muted/30">
          <MetaLine
            className="text-[11px] text-muted-foreground tabular-nums"
            parts={[`${charCount.toLocaleString()} chars`, `${lineCount.toLocaleString()} lines`]}
          />
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave} disabled={!canSave} className="min-w-20">
              Attach snippet
            </Button>
          </div>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
