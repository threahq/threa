import type { ModelMessage } from "ai"
import { isOpeningCallsPrompt } from "@threahq/agent-runtime"
import { AgentToolNames } from "@threahq/types"
import { MSG_AUTHOR_TAG } from "../pointer-tags"
import { renderToolOutput } from "./service"

const VOUCHING_TOOLS: ReadonlySet<string> = new Set([
  AgentToolNames.WEB_SEARCH,
  AgentToolNames.READ_URL,
  AgentToolNames.GENERAL_RESEARCH,
])

function matchForms(url: string): string[] {
  const withoutScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
  const forms = [url, withoutScheme].flatMap((form) => [form, form.replace(/\/$/, "")])
  return [...new Set(forms)].filter((form) => form.length > 0)
}

function userText(message: ModelMessage): string {
  if (typeof message.content === "string") return message.content
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
}

const CONTINUES_URL = /[\w.~%@+:/?=&#-]/
const SCHEME_CHAR = /[a-z0-9+.-]/i
const TRAILING_PUNCTUATION = /[.?:]/
const CLOSES_URL = /[\s)\]>"'`,;!]/

function startsUrlAt(text: string, index: number): boolean {
  if (text.endsWith("://", index)) {
    let schemeStart = index - 3
    while (schemeStart > 0 && SCHEME_CHAR.test(text[schemeStart - 1]!)) schemeStart--
    return schemeStart < index - 3 && startsUrlAt(text, schemeStart)
  }
  return index === 0 || !CONTINUES_URL.test(text[index - 1]!)
}

function endsUrlAt(text: string, end: number): boolean {
  let after = text[end] === "/" ? end + 1 : end
  while (after < text.length && TRAILING_PUNCTUATION.test(text[after]!)) after++
  return after === text.length || CLOSES_URL.test(text[after]!)
}

function mentions(text: string, forms: string[]): boolean {
  return forms.some((form) => {
    for (let index = text.indexOf(form); index !== -1; index = text.indexOf(form, index + 1)) {
      if (startsUrlAt(text, index) && endsUrlAt(text, index + form.length)) return true
    }
    return false
  })
}

function containsAny(value: unknown, forms: string[]): boolean {
  if (typeof value === "string") return forms.some((form) => value.includes(form))
  if (Array.isArray(value)) return value.some((item) => containsAny(item, forms))
  if (value && typeof value === "object") return Object.values(value).some((item) => containsAny(item, forms))
  return false
}

export function urlCameFromOutside(messages: ModelMessage[], url: string): boolean {
  const forms = matchForms(url)

  const callInputs = new Map<string, unknown[]>()
  for (const message of messages) {
    if (message.role !== "assistant" || typeof message.content === "string") continue
    for (const part of message.content) {
      if (part.type === "tool-call") {
        callInputs.set(part.toolCallId, [...(callInputs.get(part.toolCallId) ?? []), part.input])
      }
    }
  }

  return messages.some((message) => {
    if (message.role === "user") {
      const text = userText(message).trim()
      return (MSG_AUTHOR_TAG.test(text) || isOpeningCallsPrompt(message)) && mentions(text, forms)
    }
    if (message.role !== "tool") return false
    return message.content.some((part) => {
      if (part.type !== "tool-result" || !VOUCHING_TOOLS.has(part.toolName)) return false
      const inputs = callInputs.get(part.toolCallId)
      if (!inputs || containsAny(inputs, forms)) return false
      return mentions(renderToolOutput(part.output), forms)
    })
  })
}
