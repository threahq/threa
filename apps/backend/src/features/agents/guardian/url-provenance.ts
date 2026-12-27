import type { ModelMessage } from "ai"
import {
  MSG_AUTHOR_TAG,
  isOpeningCallsPrompt,
  urlHasProvenance,
  type UrlProvenanceSources,
} from "@threahq/agent-runtime"
import { AgentToolNames, AuthorTypes } from "@threahq/types"
import { authorTypeOfId } from "@threahq/backend-common"

function writtenByPerson(text: string): boolean {
  const authorId = MSG_AUTHOR_TAG.exec(text)?.groups?.authorId
  return authorId !== undefined && authorTypeOfId(authorId) === AuthorTypes.USER
}

const PLAINTEXT_SOURCES: UrlProvenanceSources = {
  vouchingTools: new Set([AgentToolNames.WEB_SEARCH, AgentToolNames.READ_URL]),
  trustsUserMessage: (message, text) => writtenByPerson(text) || isOpeningCallsPrompt(message),
}

export function urlCameFromOutside(messages: ModelMessage[], url: string): boolean {
  return urlHasProvenance(messages, url, PLAINTEXT_SOURCES)
}
