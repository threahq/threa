import { useCallback, useMemo, type RefObject } from "react"
import type { JSONContent } from "@threahq/types"
import type { RichEditorHandle } from "@/components/editor"
import { convertForAlternative } from "@/components/editor/reference-conversions"
import type { ComposerSendWarning, SendTone } from "@/lib/reference-audience"
import { useSendAsk } from "./use-send-ask"

export interface SendButtonWarning {
  tone: SendTone
  short: string
}

export function useEditorSendAsk({
  sendWarning,
  awaitSendWarning,
  content,
  editorRef,
  workspaceId,
  compact,
  sentReferenceKeys,
}: {
  sendWarning: ComposerSendWarning | null
  awaitSendWarning?: (() => Promise<ComposerSendWarning | null>) | null
  content: JSONContent
  editorRef: RefObject<RichEditorHandle | null>
  workspaceId: string | undefined
  compact: boolean
  sentReferenceKeys?: ReadonlySet<string>
}) {
  const { copy, question, submit, answer, dismiss, cancel, recordAlternative } = useSendAsk({
    sendWarning,
    awaitSendWarning,
    content,
  })

  const refocusEditor = useCallback(() => {
    if (!compact) editorRef.current?.focus()
  }, [compact, editorRef])

  const answerQuestion = useCallback(() => {
    answer()
    refocusEditor()
  }, [answer, refocusEditor])

  const closeQuestion = useCallback(() => {
    dismiss()
    refocusEditor()
  }, [dismiss, refocusEditor])

  const escapeQuestion = useCallback(
    (event: { preventDefault(): void }) => {
      if (!question) return false
      event.preventDefault()
      closeQuestion()
      return true
    },
    [question, closeQuestion]
  )

  const takeAlternative = useCallback(() => {
    const editor = editorRef.current?.getEditor()
    if (!editor || !workspaceId || !question) return
    convertForAlternative(editor, workspaceId, question, sentReferenceKeys)
    recordAlternative()
    refocusEditor()
  }, [editorRef, workspaceId, question, sentReferenceKeys, recordAlternative, refocusEditor])

  const labelWithWarning = useCallback((label: string) => (copy ? `${label} — ${copy.short}` : label), [copy])
  const warning = useMemo<SendButtonWarning | null>(
    () => (sendWarning && copy ? { tone: sendWarning.warning.tone, short: copy.short } : null),
    [sendWarning, copy]
  )

  return {
    question,
    submit,
    dismiss,
    cancel,
    answerQuestion,
    closeQuestion,
    escapeQuestion,
    takeAlternative,
    labelWithWarning,
    warning,
  }
}
