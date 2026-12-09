import { useEffect, useMemo, useRef, useState } from "react"
import { StreamTypes, type JSONContent, type Stream, type StreamType } from "@threahq/types"
import { useCommittedText } from "@/components/settings/committed-field"
import { settingIds, SaveError, SaveIndicator } from "@/components/settings/setting-primitives"
import { SETTING_INPUT_FRAME } from "@/components/settings/setting-text"
import { cn } from "@/lib/utils"
import { RichEditor, type RichEditorHandle } from "@/components/editor"
import { parseMarkdown, serializeToMarkdown } from "@/components/editor/editor-markdown"
import { useUpdateStream, useWorkspaceEmoji } from "@/hooks"
import { useInputMode } from "@/hooks/use-input-mode"

function descriptionPlaceholder(streamType: StreamType): string {
  if (streamType === StreamTypes.CHANNEL) return "What is this channel about?"
  if (streamType === StreamTypes.SCRATCHPAD) return "What is this scratchpad for?"
  return "Add a description…"
}

const DESCRIPTION_ERROR_ID = settingIds("stream-description").error

export function DescriptionSection({
  workspaceId,
  stream,
  locked = false,
}: {
  workspaceId: string
  stream: Stream
  locked?: boolean
}) {
  const updateMutation = useUpdateStream(workspaceId, stream.id)
  const { toEmoji } = useWorkspaceEmoji(workspaceId)
  const disableSelectionToolbar = useInputMode() === "touch"
  const editorRef = useRef<RichEditorHandle>(null)

  const savedMarkdown = useMemo(
    () => (stream.descriptionJson ? serializeToMarkdown(stream.descriptionJson) : (stream.description ?? "")).trim(),
    [stream.descriptionJson, stream.description]
  )
  const seedContent = (): JSONContent =>
    stream.descriptionJson ??
    parseMarkdown(stream.description ?? "", undefined, toEmoji, { enableSlashCommands: false })
  const [contentJson, setContentJson] = useState<JSONContent>(seedContent)
  const latestJson = useRef(contentJson)
  const editorMarkdown = useRef(savedMarkdown)

  const field = useCommittedText<HTMLDivElement>({
    saved: savedMarkdown,
    commit: () => updateMutation.mutateAsync({ descriptionJson: latestJson.current }),
    failureMessage: "Couldn't save the description",
  })

  useEffect(() => {
    if (field.dirty || field.state.kind !== "idle" || editorMarkdown.current === savedMarkdown) return
    const seed = seedContent()
    editorMarkdown.current = savedMarkdown
    latestJson.current = seed
    setContentJson(seed)
  }, [field.dirty, field.state.kind, savedMarkdown])

  const onEditorChange = (next: JSONContent) => {
    latestJson.current = next
    editorMarkdown.current = serializeToMarkdown(next).trim()
    setContentJson(next)
    field.onChange(editorMarkdown.current)
  }

  return (
    <div className="space-y-1.5">
      <div
        ref={field.fieldRef}
        className={cn("relative", SETTING_INPUT_FRAME)}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
          editorRef.current?.getEditor()?.commands.commitEmoticon()
          void field.save()
        }}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button,a,input,textarea,[contenteditable],[role='button']")) return
          editorRef.current?.focus()
        }}
      >
        <RichEditor
          key={String(locked)}
          ref={editorRef}
          value={contentJson}
          onChange={onEditorChange}
          onSubmit={() => void field.save()}
          placeholder={descriptionPlaceholder(stream.type)}
          messageSendMode="cmdEnter"
          disableSelectionToolbar={disableSelectionToolbar}
          ariaLabel="Stream description editor"
          ariaErrorMessage={field.state.kind === "error" ? DESCRIPTION_ERROR_ID : undefined}
          disabled={locked}
          className="min-h-0 pr-6 [&_.tiptap]:min-h-[100px] [&_.tiptap]:max-h-[320px]"
          enableCommands={false}
          enableMemoEmbed={false}
        />
        <span className="pointer-events-none absolute right-3 top-3">
          <SaveIndicator state={field.state} />
        </span>
      </div>
      <SaveError state={field.state} id={DESCRIPTION_ERROR_ID} />
    </div>
  )
}
