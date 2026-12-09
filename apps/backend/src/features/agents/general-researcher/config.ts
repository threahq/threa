import { AgentToolNames, type AgentToolName } from "@threahq/types"

export {
  GENERAL_RESEARCH_MODEL_ID,
  GENERAL_RESEARCH_TEMPERATURE,
  GENERAL_RESEARCH_MAX_ITERATIONS,
} from "@threahq/agent-runtime"

export const GENERAL_RESEARCH_TOOL_POLICY: AgentToolName[] = [
  AgentToolNames.WEB_SEARCH,
  AgentToolNames.READ_URL,
  AgentToolNames.SEARCH_MESSAGES,
  AgentToolNames.SEARCH_STREAMS,
  AgentToolNames.SEARCH_USERS,
  AgentToolNames.GET_STREAM_MESSAGES,
  AgentToolNames.SEARCH_ATTACHMENTS,
  AgentToolNames.READ_ATTACHMENT,
  AgentToolNames.DESCRIBE_MEMO,
  AgentToolNames.GITHUB_REPOS,
  AgentToolNames.GITHUB_COMMITS,
  AgentToolNames.GITHUB_PULLS,
  AgentToolNames.GITHUB_CONTENT,
  AgentToolNames.GITHUB_WORKFLOWS,
  AgentToolNames.GITHUB_RELEASES,
  AgentToolNames.GITHUB_ISSUES,
  AgentToolNames.LINEAR_LIST_ISSUES,
  AgentToolNames.LINEAR_GET_ISSUE,
  AgentToolNames.LINEAR_LIST_PROJECTS,
  AgentToolNames.LINEAR_GET_PROJECT,
]
