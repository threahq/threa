import type { AgentToolName } from "./constants"

export const TOOL_PRIVACY_CATEGORIES = ["messaging", "web", "workspace", "github", "linear"] as const
export type ToolPrivacyCategory = (typeof TOOL_PRIVACY_CATEGORIES)[number]

export const TOOL_PRIVACY_CATEGORY_LABELS: Record<ToolPrivacyCategory, string> = {
  messaging: "Messaging & participation",
  web: "Web",
  workspace: "Workspace",
  github: "GitHub",
  linear: "Linear",
}

export const ToolPrivacyCategories = {
  MESSAGING: "messaging",
  WEB: "web",
  WORKSPACE: "workspace",
  GITHUB: "github",
  LINEAR: "linear",
} as const satisfies Record<string, ToolPrivacyCategory>

export const TOOL_CATEGORIES_BY_NAME = {
  send_message: ["messaging"],
  react_to_message: ["messaging"],
  schedule_follow_up: ["messaging"],
  list_follow_ups: ["messaging"],
  cancel_follow_up: ["messaging"],
  update_follow_up: ["messaging"],
  update_stream_brief: ["messaging"],
  read_doc: ["messaging"],
  edit_doc: ["messaging"],
  insert_block: ["messaging"],
  move_block: ["messaging"],
  delete_block: ["messaging"],
  set_doc_title: ["messaging"],
  create_doc: ["messaging"],
  delegate_task: ["messaging"],
  start_subagent: ["messaging"],
  report_back: ["messaging"],
  threa_guide: ["messaging"],

  web_search: ["web"],
  read_url: ["web"],
  general_research: ["web"],

  search_messages: ["workspace"],
  search_streams: ["workspace"],
  search_users: ["workspace"],
  get_stream_messages: ["workspace"],
  search_attachments: ["workspace"],
  read_attachment: ["workspace"],
  run_command: ["workspace"],
  describe_memo: ["workspace"],
  save_memo: ["workspace"],
  update_user_settings: ["workspace"],

  github_repos: ["github", "web"],
  github_commits: ["github", "web"],
  github_pulls: ["github", "web"],
  github_content: ["github", "web"],
  github_workflows: ["github", "web"],
  github_releases: ["github", "web"],
  github_issues: ["github", "web"],

  linear_list_issues: ["linear"],
  linear_get_issue: ["linear"],
  linear_list_projects: ["linear"],
  linear_get_project: ["linear"],
} as const satisfies Record<AgentToolName, readonly [ToolPrivacyCategory, ...ToolPrivacyCategory[]]>

export type ToolPrivacyPolicy = ToolPrivacyCategory[] | null

export function isToolCategoryAllowed(
  allowed: ToolPrivacyCategory[] | null | undefined,
  category: ToolPrivacyCategory
): boolean {
  if (category === "messaging") return true
  if (allowed === null || allowed === undefined) return true
  return allowed.includes(category)
}

export function areToolCategoriesAllowed(
  allowed: ToolPrivacyCategory[] | null | undefined,
  categories: readonly ToolPrivacyCategory[]
): boolean {
  if (categories.length === 0) return true
  if (categories.includes("messaging")) return true
  if (allowed === null || allowed === undefined) return true
  return categories.some((category) => allowed.includes(category))
}

export function isToolAllowedByPolicy(
  allowed: ToolPrivacyCategory[] | null | undefined,
  toolName: AgentToolName
): boolean {
  return areToolCategoriesAllowed(allowed, TOOL_CATEGORIES_BY_NAME[toolName])
}
