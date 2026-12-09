export { type WorkspaceToolDeps } from "./tool-deps"

export {
  createSearchMessagesTool,
  createSearchStreamsTool,
  createSearchUsersTool,
  createGetStreamMessagesTool,
  type SearchStreamsInput,
} from "./search-workspace-tool"
export { createSearchAttachmentsTool } from "./search-attachments-tool"
export { createReadAttachmentTool } from "./read-attachment-tool"
export { createRunCommandTool, bindStreamSandbox, type StreamSandboxDeps } from "./run-command-tool"
export { createDescribeMemoTool } from "./describe-memo-tool"
export { createThreaGuideTool } from "./threa-guide-tool"
export { createReactToMessageTool } from "./react-to-message-tool"
export { createScheduleFollowUpTool } from "./schedule-follow-up-tool"
export { createListFollowUpsTool } from "./list-follow-ups-tool"
export { createCancelFollowUpTool } from "./cancel-follow-up-tool"
export { createUpdateFollowUpTool } from "./update-follow-up-tool"
export { createUpdateStreamBriefTool } from "./update-stream-brief-tool"
export {
  createReadDocTool,
  createEditDocTool,
  createInsertBlockTool,
  createMoveBlockTool,
  createDeleteBlockTool,
  createSetDocTitleTool,
  createCreateDocTool,
} from "./doc-tools"
export { createUpdateUserSettingsTool, canOfferUserSettings } from "./update-user-settings-tool"
export { createDelegateTaskTool } from "./delegate-task-tool"
export { createStartSubagentTool, canOfferSubagentDelegation } from "./start-subagent-tool"
export { createReportBackTool } from "./report-back-tool"
export { createSaveMemoTool } from "./save-memo-tool"
export {
  createWorkspaceResearchTool,
  WORKSPACE_RESEARCH_TOOL_NAME,
  type RunWorkspaceAgentOptions,
} from "./workspace-research-tool"
export { createGeneralResearchTool, type RunGeneralResearchOptions } from "./general-research-tool"
export {
  createGithubReposTool,
  createGithubCommitsTool,
  createGithubPullsTool,
  createGithubContentTool,
  createGithubWorkflowsTool,
  createGithubReleasesTool,
  createGithubIssuesTool,
  createMemoizedGithubClient,
  type GitHubToolDeps,
} from "./github"
export {
  createLinearListIssuesTool,
  createLinearGetIssueTool,
  createLinearListProjectsTool,
  createLinearGetProjectTool,
  createMemoizedLinearClient,
  type LinearToolDeps,
} from "./linear"

/**
 * A null `enabledTools` enables all tools (backwards-compatible default).
 */
export function isToolEnabled(enabledTools: string[] | null, toolName: string): boolean {
  if (enabledTools === null) return true
  return enabledTools.includes(toolName)
}
