import { AGENT_TOOL_NAMES, type AgentToolName } from "./constants"
import { TOOL_TIERS_BY_NAME, ToolTiers } from "./tool-tiers"

export const TOOL_EFFECT_KINDS = [
  "settings",
  "delegation",
  "subagent",
  "memo",
  "follow_up",
  "brief",
  "doc",
  "other",
] as const
export type ToolEffectKind = (typeof TOOL_EFFECT_KINDS)[number]

export interface AgentToolEffect {
  kind: ToolEffectKind
  label?: string
  target?: string
  before?: string
  after?: string
}

export const EFFECT_LABEL_MAX_CHARS = 120

export const EFFECTS_PER_CALL_MAX = 20

export const EFFECTS_PER_SESSION_MAX = 40

export const MUTATING_TOOLS = {
  schedule_follow_up: true,
  cancel_follow_up: true,
  update_follow_up: true,
  update_stream_brief: true,
  edit_doc: true,
  insert_block: true,
  move_block: true,
  delete_block: true,
  set_doc_title: true,
  create_doc: true,
  save_memo: true,
  delegate_task: true,
  update_user_settings: true,
  start_subagent: true,
  run_command: true,

  send_message: false,
  react_to_message: false,
  report_back: false,

  list_follow_ups: false,
  read_doc: false,
  web_search: false,
  read_url: false,
  general_research: false,
  search_messages: false,
  search_streams: false,
  search_users: false,
  get_stream_messages: false,
  search_attachments: false,
  read_attachment: false,
  describe_memo: false,
  threa_guide: false,
  github_repos: false,
  github_commits: false,
  github_pulls: false,
  github_content: false,
  github_workflows: false,
  github_releases: false,
  github_issues: false,
  linear_list_issues: false,
  linear_get_issue: false,
  linear_list_projects: false,
  linear_get_project: false,
} as const satisfies Record<AgentToolName, boolean>

export function toolMutates(name: string): boolean {
  return name in MUTATING_TOOLS && MUTATING_TOOLS[name as AgentToolName]
}

export const MUTATING_TOOL_NAMES: readonly AgentToolName[] = AGENT_TOOL_NAMES.filter((name) => MUTATING_TOOLS[name])

function truncate(value: string): string {
  return value.length > EFFECT_LABEL_MAX_CHARS ? value.slice(0, EFFECT_LABEL_MAX_CHARS) : value
}

export function resolveToolEffects(toolName: string, declared: AgentToolEffect[] | undefined): AgentToolEffect[] {
  if (declared !== undefined) {
    return declared.slice(0, EFFECTS_PER_CALL_MAX).map((effect) => ({
      ...effect,
      ...(effect.label !== undefined ? { label: truncate(effect.label) } : {}),
      ...(effect.target !== undefined ? { target: truncate(effect.target) } : {}),
      ...(effect.before !== undefined ? { before: truncate(effect.before) } : {}),
      ...(effect.after !== undefined ? { after: truncate(effect.after) } : {}),
    }))
  }
  return toolMutates(toolName) ? [{ kind: "other" }] : []
}

export function guardedToolsMissingFromMutating(): AgentToolName[] {
  return AGENT_TOOL_NAMES.filter((name) => TOOL_TIERS_BY_NAME[name] >= ToolTiers.GUARDED && !MUTATING_TOOLS[name])
}
