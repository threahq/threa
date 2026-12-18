import { AgentToolNames } from "@threahq/types"
import type { GuideArticle } from "@threahq/user-guide"
import {
  createWebSearchTool,
  createReadUrlTool,
  createWebPageOpener,
  screenWebToolOutput,
  type AgentTool,
  type PageBrowser,
  type ToolOutputScreen,
  type WebSearchEngine,
  type WebSearchJudge,
} from "@threahq/agent-runtime"
import type { WorkspaceAgentResult } from "../researcher"
import type { GeneralResearchResult } from "../general-researcher"
import type { GitHubToolDeps, LinearToolDeps, RunGeneralResearchOptions, RunWorkspaceAgentOptions } from "../tools"
import type {
  DelegateTaskToolDeps,
  DocToolDeps,
  StartSubagentToolDeps,
  ReportBackToolDeps,
  FollowUpToolDeps,
  ReactionToolDeps,
  RunCommandToolDeps,
  SaveMemoToolDeps,
  UpdateStreamBriefToolDeps,
  UpdateUserSettingsToolDeps,
  WorkspaceToolDeps,
} from "../tools/tool-deps"
import { logger } from "../../../lib/logger"
import { urlCameFromOutside } from "../guardian/url-provenance"
import {
  createGeneralResearchTool,
  createSearchMessagesTool,
  createSearchStreamsTool,
  createSearchUsersTool,
  createGetStreamMessagesTool,
  createSearchAttachmentsTool,
  createReadAttachmentTool,
  createRunCommandTool,
  createDescribeMemoTool,
  createThreaGuideTool,
  createReactToMessageTool,
  createScheduleFollowUpTool,
  createListFollowUpsTool,
  createCancelFollowUpTool,
  createUpdateFollowUpTool,
  createUpdateStreamBriefTool,
  createReadDocTool,
  createEditDocTool,
  createInsertBlockTool,
  createMoveBlockTool,
  createDeleteBlockTool,
  createSetDocTitleTool,
  createCreateDocTool,
  createUpdateUserSettingsTool,
  createDelegateTaskTool,
  createStartSubagentTool,
  createReportBackTool,
  createSaveMemoTool,
  createWorkspaceResearchTool,
  createGithubReposTool,
  createGithubCommitsTool,
  createGithubPullsTool,
  createGithubContentTool,
  createGithubWorkflowsTool,
  createGithubReleasesTool,
  createGithubIssuesTool,
  createLinearListIssuesTool,
  createLinearGetIssueTool,
  createLinearListProjectsTool,
  createLinearGetProjectTool,
  isToolEnabled,
} from "../tools"

export interface ToolSetConfig {
  enabledTools: string[] | null
  webSearchEngines?: WebSearchEngine[]
  guideArticles?: readonly GuideArticle[]
  pageBrowser?: PageBrowser
  screenOutput?: ToolOutputScreen
  judgeSearch?: WebSearchJudge
  currentTime?: string
  timezone?: string
  runWorkspaceAgent?: (query: string, opts: RunWorkspaceAgentOptions) => Promise<WorkspaceAgentResult>
  runGeneralResearch?: (query: string, opts: RunGeneralResearchOptions) => Promise<GeneralResearchResult>
  workspace?: WorkspaceToolDeps
  reactions?: ReactionToolDeps
  followUps?: FollowUpToolDeps
  brief?: UpdateStreamBriefToolDeps
  briefVersion?: number
  docs?: DocToolDeps
  delegation?: DelegateTaskToolDeps
  subagentDelegation?: StartSubagentToolDeps
  reportBack?: ReportBackToolDeps
  saveMemo?: SaveMemoToolDeps
  settings?: UpdateUserSettingsToolDeps
  sandbox?: RunCommandToolDeps
  github?: GitHubToolDeps
  linear?: LinearToolDeps
  supportsVision?: boolean
  reviewReadUrlEgress?: boolean
}

export function buildToolSet(config: ToolSetConfig): AgentTool[] {
  const {
    enabledTools,
    webSearchEngines,
    guideArticles,
    pageBrowser,
    screenOutput,
    judgeSearch,
    currentTime,
    timezone,
    runWorkspaceAgent,
    runGeneralResearch,
    workspace,
    reactions,
    followUps,
    brief,
    briefVersion,
    docs,
    delegation,
    subagentDelegation,
    reportBack,
    saveMemo,
    settings,
    sandbox,
    github,
    linear,
    supportsVision,
  } = config

  if (!github && enabledTools !== null) {
    const requestedGithubTools = enabledTools.filter((t) => t.startsWith("github_"))
    if (requestedGithubTools.length > 0) {
      logger.warn(
        { requestedGithubTools },
        "persona has GitHub tools enabled but no GitHub deps were provided; the tools will be silently unavailable"
      )
    }
  }

  if (!linear && enabledTools !== null) {
    const requestedLinearTools = enabledTools.filter((t) => t.startsWith("linear_"))
    if (requestedLinearTools.length > 0) {
      logger.warn(
        { requestedLinearTools },
        "persona has Linear tools enabled but no Linear deps were provided; the tools will be silently unavailable"
      )
    }
  }

  const readUrl = isToolEnabled(enabledTools, AgentToolNames.READ_URL)
    ? createReadUrlTool({
        supportsVision,
        pageBrowser,
        urlNeedsReview: config.reviewReadUrlEgress ? (url, messages) => !urlCameFromOutside(messages, url) : undefined,
      })
    : null

  const tools: Array<AgentTool | null> = [
    runWorkspaceAgent ? createWorkspaceResearchTool({ runWorkspaceAgent }) : null,

    runGeneralResearch && isToolEnabled(enabledTools, AgentToolNames.GENERAL_RESEARCH)
      ? createGeneralResearchTool({ runGeneralResearch, scope: "workspace-web-integrations" })
      : null,

    webSearchEngines && webSearchEngines.length > 0 && isToolEnabled(enabledTools, AgentToolNames.WEB_SEARCH)
      ? createWebSearchTool({
          engines: webSearchEngines,
          currentTime,
          timezone,
          judge: judgeSearch,
          openPage: readUrl ? createWebPageOpener(readUrl) : undefined,
        })
      : null,
    readUrl,

    guideArticles && isToolEnabled(enabledTools, AgentToolNames.THREA_GUIDE)
      ? createThreaGuideTool({ articles: guideArticles })
      : null,

    workspace && isToolEnabled(enabledTools, AgentToolNames.SEARCH_MESSAGES)
      ? createSearchMessagesTool(workspace)
      : null,
    workspace && isToolEnabled(enabledTools, AgentToolNames.SEARCH_STREAMS) ? createSearchStreamsTool(workspace) : null,
    workspace && isToolEnabled(enabledTools, AgentToolNames.SEARCH_USERS) ? createSearchUsersTool(workspace) : null,
    workspace && isToolEnabled(enabledTools, AgentToolNames.GET_STREAM_MESSAGES)
      ? createGetStreamMessagesTool(workspace)
      : null,

    workspace && isToolEnabled(enabledTools, AgentToolNames.SEARCH_ATTACHMENTS)
      ? createSearchAttachmentsTool(workspace)
      : null,
    workspace && isToolEnabled(enabledTools, AgentToolNames.READ_ATTACHMENT)
      ? createReadAttachmentTool(workspace, { supportsVision: Boolean(supportsVision) })
      : null,
    workspace && sandbox && isToolEnabled(enabledTools, AgentToolNames.RUN_COMMAND)
      ? createRunCommandTool(workspace, sandbox)
      : null,
    workspace && isToolEnabled(enabledTools, AgentToolNames.DESCRIBE_MEMO) ? createDescribeMemoTool(workspace) : null,
    workspace && reactions && isToolEnabled(enabledTools, AgentToolNames.REACT_TO_MESSAGE)
      ? createReactToMessageTool(workspace, reactions)
      : null,
    followUps && isToolEnabled(enabledTools, AgentToolNames.SCHEDULE_FOLLOW_UP)
      ? createScheduleFollowUpTool(followUps, { timezone, currentTime })
      : null,
    followUps && isToolEnabled(enabledTools, AgentToolNames.LIST_FOLLOW_UPS)
      ? createListFollowUpsTool(followUps, { timezone })
      : null,
    followUps && isToolEnabled(enabledTools, AgentToolNames.CANCEL_FOLLOW_UP)
      ? createCancelFollowUpTool(followUps)
      : null,
    followUps && isToolEnabled(enabledTools, AgentToolNames.UPDATE_FOLLOW_UP)
      ? createUpdateFollowUpTool(followUps, { timezone, currentTime })
      : null,
    brief && isToolEnabled(enabledTools, AgentToolNames.UPDATE_STREAM_BRIEF)
      ? createUpdateStreamBriefTool(brief, { currentVersion: briefVersion ?? 0 })
      : null,
    docs && isToolEnabled(enabledTools, AgentToolNames.READ_DOC) ? createReadDocTool(docs) : null,
    docs && isToolEnabled(enabledTools, AgentToolNames.EDIT_DOC) ? createEditDocTool(docs) : null,
    docs && isToolEnabled(enabledTools, AgentToolNames.INSERT_BLOCK) ? createInsertBlockTool(docs) : null,
    docs && isToolEnabled(enabledTools, AgentToolNames.MOVE_BLOCK) ? createMoveBlockTool(docs) : null,
    docs && isToolEnabled(enabledTools, AgentToolNames.DELETE_BLOCK) ? createDeleteBlockTool(docs) : null,
    docs && isToolEnabled(enabledTools, AgentToolNames.SET_DOC_TITLE) ? createSetDocTitleTool(docs) : null,
    docs && isToolEnabled(enabledTools, AgentToolNames.CREATE_DOC) ? createCreateDocTool(docs) : null,
    delegation && isToolEnabled(enabledTools, AgentToolNames.DELEGATE_TASK) ? createDelegateTaskTool(delegation) : null,
    subagentDelegation && isToolEnabled(enabledTools, AgentToolNames.START_SUBAGENT)
      ? createStartSubagentTool(subagentDelegation)
      : null,
    reportBack ? createReportBackTool(reportBack) : null,
    saveMemo && isToolEnabled(enabledTools, AgentToolNames.SAVE_MEMO) ? createSaveMemoTool(saveMemo) : null,
    settings && isToolEnabled(enabledTools, AgentToolNames.UPDATE_USER_SETTINGS)
      ? createUpdateUserSettingsTool(settings)
      : null,

    github && isToolEnabled(enabledTools, AgentToolNames.GITHUB_REPOS) ? createGithubReposTool(github) : null,
    github && isToolEnabled(enabledTools, AgentToolNames.GITHUB_COMMITS) ? createGithubCommitsTool(github) : null,
    github && isToolEnabled(enabledTools, AgentToolNames.GITHUB_PULLS) ? createGithubPullsTool(github) : null,
    github && isToolEnabled(enabledTools, AgentToolNames.GITHUB_CONTENT) ? createGithubContentTool(github) : null,
    github && isToolEnabled(enabledTools, AgentToolNames.GITHUB_WORKFLOWS) ? createGithubWorkflowsTool(github) : null,
    github && isToolEnabled(enabledTools, AgentToolNames.GITHUB_RELEASES) ? createGithubReleasesTool(github) : null,
    github && isToolEnabled(enabledTools, AgentToolNames.GITHUB_ISSUES) ? createGithubIssuesTool(github) : null,

    linear && isToolEnabled(enabledTools, AgentToolNames.LINEAR_LIST_ISSUES)
      ? createLinearListIssuesTool(linear)
      : null,
    linear && isToolEnabled(enabledTools, AgentToolNames.LINEAR_GET_ISSUE) ? createLinearGetIssueTool(linear) : null,
    linear && isToolEnabled(enabledTools, AgentToolNames.LINEAR_LIST_PROJECTS)
      ? createLinearListProjectsTool(linear)
      : null,
    linear && isToolEnabled(enabledTools, AgentToolNames.LINEAR_GET_PROJECT)
      ? createLinearGetProjectTool(linear)
      : null,
  ]

  const built = tools.filter((t): t is AgentTool => t !== null)
  return screenOutput ? screenWebToolOutput(built, screenOutput) : built
}
