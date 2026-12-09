import type { AgentTool } from "@threahq/agent-runtime"
import { AgentToolNames, AuthorTypes } from "@threahq/types"
import { extractUrls, getAppOrigins } from "../../link-previews"
import type { Message } from "../../messaging"

const OPENED_LINKS = 2

export function messageLinkCalls(
  message: Message | null,
  tools: AgentTool[]
): Array<{ toolName: string; input: { url: string } }> | undefined {
  if (message?.authorType !== AuthorTypes.USER) return undefined
  if (!tools.some((tool) => tool.name === AgentToolNames.READ_URL)) return undefined
  const appOrigins = getAppOrigins()
  const urls = extractUrls(message.contentJson, appOrigins)
    .filter((url) => !appOrigins.includes(new URL(url).origin))
    .slice(0, OPENED_LINKS)
  return urls.length > 0 ? urls.map((url) => ({ toolName: AgentToolNames.READ_URL, input: { url } })) : undefined
}
