import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { JSONContent, ReferenceAudience } from "@threahq/types"
import {
  audienceQuestionCopy,
  type AudienceQuestionCopy,
  type ComposerSendWarning,
  type SendTone,
  type SendVerb,
  type SendWarning,
} from "@/lib/reference-audience"
import { unstampedMarkdown } from "@/lib/display-stamps"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import type { ComposerSubmitOptions } from "./message-composer"

type Send = (options?: ComposerSubmitOptions) => void

export interface SendAskQuestion {
  tone: SendTone
  copy: AudienceQuestionCopy
  lead: ReferenceAudience
  convertibleStreamIds: string[]
}

function askKeyOf(sendWarning: ComposerSendWarning | null): string {
  if (!sendWarning) return ""
  const { warning, targetKey } = sendWarning
  return `${targetKey}|${warning.tone}:${warning.exposed.reveal.join(",")}:${warning.exposed.unreachable.join(",")}`
}

function consentKeys(targetKey: string, exposed: SendWarning["exposed"]): string[] {
  return (["reveal", "unreachable"] as const).flatMap((tone) =>
    exposed[tone].map((streamId) => `${targetKey}|${tone}|${streamId}`)
  )
}

function exposedAfterAlternative({ tone, exposed, convertibleStreamIds }: SendWarning): SendWarning["exposed"] {
  const converted = new Set(convertibleStreamIds)
  if (tone === "reveal") {
    return {
      reveal: exposed.reveal.filter((id) => !converted.has(id)),
      unreachable: convertibleStreamIds,
    }
  }
  return { reveal: convertibleStreamIds, unreachable: exposed.unreachable }
}

function submitOptionsFor(sendWarning: ComposerSendWarning | null): ComposerSubmitOptions | undefined {
  return sendWarning?.settled && sendWarning.warning.tone === "reveal" ? { confirmedPrivacyWarning: true } : undefined
}

export function useSendAsk({
  sendWarning,
  awaitSendWarning,
  content,
}: {
  sendWarning: ComposerSendWarning | null
  awaitSendWarning?: (() => Promise<ComposerSendWarning | null>) | null
  content: JSONContent
}) {
  const copy = useMemo(
    () => (sendWarning ? audienceQuestionCopy(sendWarning.warning, sendWarning.names) : null),
    [sendWarning]
  )
  const askKey = askKeyOf(sendWarning)
  const [asked, setAsked] = useState<{ key: string; signature: string; send: Send; verb: SendVerb } | null>(null)
  const consented = useRef(new Set<string>())
  const waiting = useRef<{ verb: SendVerb } | null>(null)
  const latest = useRef({ content, sendWarning, awaitSendWarning })
  latest.current = { content, sendWarning, awaitSendWarning }

  const contentIsEmpty = isEmptyContent(content)
  useEffect(() => {
    if (contentIsEmpty) consented.current = new Set()
  }, [contentIsEmpty])

  const signature = useMemo(() => unstampedMarkdown(content), [content])
  const open = useMemo(
    () => (sendWarning && asked?.key === askKey && asked.signature === signature ? asked : null),
    [sendWarning, asked, askKey, signature]
  )
  const question: SendAskQuestion | null = useMemo(
    () =>
      sendWarning && open
        ? {
            tone: sendWarning.warning.tone,
            copy: audienceQuestionCopy(sendWarning.warning, sendWarning.names, open.verb),
            lead: sendWarning.warning.lead,
            convertibleStreamIds: sendWarning.warning.convertibleStreamIds,
          }
        : null,
    [sendWarning, open]
  )

  const record = useCallback((targetKey: string, exposed: SendWarning["exposed"]) => {
    consented.current = new Set([...consented.current, ...consentKeys(targetKey, exposed)])
    setAsked(null)
  }, [])

  const sendAndRecord = useCallback(
    (answered: ComposerSendWarning | null, send: Send) => {
      send(submitOptionsFor(answered))
      if (answered) record(answered.targetKey, answered.warning.exposed)
      else setAsked(null)
    },
    [record]
  )

  const decide = useCallback(
    (decided: ComposerSendWarning | null, send: Send, verb: SendVerb) => {
      const unanswered =
        decided && consentKeys(decided.targetKey, decided.warning.exposed).some((key) => !consented.current.has(key))
      if (unanswered)
        setAsked({ key: askKeyOf(decided), signature: unstampedMarkdown(latest.current.content), send, verb })
      else sendAndRecord(decided, send)
    },
    [sendAndRecord]
  )

  const settleThenDecide = useCallback(
    async (send: Send, verb: SendVerb, mine: { verb: SendVerb }): Promise<void> => {
      const { sendWarning: current, awaitSendWarning: awaitSettled } = latest.current
      if (!awaitSettled) {
        decide(current, send, verb)
        return
      }
      const before = unstampedMarkdown(latest.current.content)
      const settled = await awaitSettled()
      if (unstampedMarkdown(latest.current.content) === before && waiting.current === mine) decide(settled, send, verb)
    },
    [decide]
  )

  const submit = useCallback(
    async (send: Send, verb: SendVerb = "Send") => {
      if (waiting.current) return
      if (open) {
        if (verb === open.verb) sendAndRecord(sendWarning, send)
        else setAsked({ ...open, send, verb })
        return
      }
      const mine = { verb }
      waiting.current = mine
      try {
        await settleThenDecide(send, verb, mine)
      } finally {
        if (waiting.current === mine) waiting.current = null
      }
    },
    [open, sendWarning, sendAndRecord, settleThenDecide]
  )

  const answer = useCallback(() => {
    if (open) sendAndRecord(sendWarning, open.send)
  }, [open, sendWarning, sendAndRecord])

  const dismiss = useCallback(() => setAsked(null), [])
  const cancel = useCallback((verb: SendVerb) => {
    if (waiting.current?.verb === verb) waiting.current = null
    setAsked((current) => (current?.verb === verb ? null : current))
  }, [])
  const recordAlternative = useCallback(() => {
    if (sendWarning) record(sendWarning.targetKey, exposedAfterAlternative(sendWarning.warning))
  }, [record, sendWarning])

  return { copy, question, submit, answer, dismiss, cancel, recordAlternative }
}
