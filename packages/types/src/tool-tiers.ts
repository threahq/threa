import { AGENT_TOOL_NAMES, type AgentToolName } from "./constants"

export const TOOL_TIERS = [1, 2, 3] as const
export type ToolTier = (typeof TOOL_TIERS)[number]

export const ToolTiers = {
  UNCHECKED: 1,
  GUARDED: 2,
  CONFIRMED: 3,
} as const satisfies Record<string, ToolTier>

export const TOOL_TIERS_BY_NAME = {
  send_message: 1,
  react_to_message: 1,
  schedule_follow_up: 1,
  list_follow_ups: 1,
  cancel_follow_up: 1,
  update_follow_up: 1,
  update_stream_brief: 1,
  read_doc: 1,
  edit_doc: 1,
  insert_block: 1,
  move_block: 1,
  delete_block: 1,
  set_doc_title: 1,
  create_doc: 1,

  web_search: 1,
  read_url: 1,
  general_research: 1,
  search_messages: 1,
  search_streams: 1,
  search_users: 1,
  get_stream_messages: 1,
  search_attachments: 1,
  read_attachment: 1,
  describe_memo: 1,
  threa_guide: 1,
  github_repos: 1,
  github_commits: 1,
  github_pulls: 1,
  github_content: 1,
  github_workflows: 1,
  github_releases: 1,
  github_issues: 1,
  linear_list_issues: 1,
  linear_get_issue: 1,
  linear_list_projects: 1,
  linear_get_project: 1,

  save_memo: 1,

  delegate_task: 2,

  start_subagent: 1,
  report_back: 1,

  run_command: 2,

  update_user_settings: 2,
} as const satisfies Record<AgentToolName, ToolTier>

export function isAgentToolName(name: string): name is AgentToolName {
  return name in TOOL_TIERS_BY_NAME
}

export function tierOfTool(name: string): ToolTier {
  return isAgentToolName(name) ? TOOL_TIERS_BY_NAME[name] : ToolTiers.UNCHECKED
}

export const GUARDED_TOOL_NAMES: readonly AgentToolName[] = AGENT_TOOL_NAMES.filter(
  (name) => TOOL_TIERS_BY_NAME[name] >= ToolTiers.GUARDED
)

export function requiresGuardianReview(tier: ToolTier): boolean {
  return tier >= ToolTiers.GUARDED
}
