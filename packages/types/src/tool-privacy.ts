import type { AgentToolName } from "./constants"

/**
 * Coarse privacy categories an agent's tools fall into, used to express a
 * per-stream (and, later, per-workspace) tool-privacy policy that is honest
 * about what a scratchpad gives up: "no tools at all", "web but nothing else",
 * "workspace reads but no web egress", and so on.
 *
 * The owner picks categories, not a 30-tool checkbox. `messaging` (the agent's
 * reply and its other in-product, egress-free tools) is never gated — an agent
 * must always be able to answer — so it is a category for completeness but is
 * always allowed regardless of policy.
 */
export const TOOL_PRIVACY_CATEGORIES = ["messaging", "web", "workspace", "github", "linear"] as const
export type ToolPrivacyCategory = (typeof TOOL_PRIVACY_CATEGORIES)[number]

/**
 * Display labels for each privacy category — the single home for this copy so the
 * per-tool checklist and the per-category policy picker can't drift (INV-33). The
 * picker keeps its own per-category `description`; the label lives here.
 */
export const TOOL_PRIVACY_CATEGORY_LABELS: Record<ToolPrivacyCategory, string> = {
  messaging: "Messaging & participation",
  web: "Web",
  workspace: "Workspace",
  github: "GitHub",
  linear: "Linear",
}

export const ToolPrivacyCategories = {
  /** Replies and other in-product tools that read no workspace data and send nothing out. Always allowed. */
  MESSAGING: "messaging",
  /** External web egress: web_search, read_url (fetch), general_research, and run_command's sandbox internet. */
  WEB: "web",
  /** Threa workspace reads: message/stream/user search, attachments, memos, and the sandbox that gets attachments. */
  WORKSPACE: "workspace",
  /** GitHub integration reads. */
  GITHUB: "github",
  /** Linear integration reads. */
  LINEAR: "linear",
} as const satisfies Record<string, ToolPrivacyCategory>

/**
 * Every agent tool's privacy categories. A tool is *one of some* categories, not
 * exactly one: a policy allowing ANY of a tool's categories permits the tool
 * (see `isToolAllowedByPolicy`).
 *
 * This is what lets `web` subsume GitHub *reads*: a public GitHub read is a
 * better-structured `read_url` against data already reachable over the open web,
 * so the GitHub read tools carry both `github` and `web`. Granting `web` then
 * implicitly grants the richer GitHub context, while granting only `github` does
 * NOT grant raw web — the asymmetry is deliberate. Linear has no public,
 * unauthenticated surface, so its tools stay `linear`-only.
 *
 * Exhaustive via `satisfies` over `AgentToolName`: a newly added tool fails to
 * compile here until it is categorized, so the privacy gate can never silently
 * miss a tool.
 */
export const TOOL_CATEGORIES_BY_NAME = {
  send_message: ["messaging"],
  // Reacting is in-product participation (like sending a reply), not data
  // egress, so it rides the always-allowed `messaging` class rather than a
  // privacy grant.
  react_to_message: ["messaging"],
  // Scheduling a follow-up is the agent planning its own future participation
  // in this stream — an in-product action like replying, not data egress or a
  // workspace read. It rides the always-allowed `messaging` class; its abuse
  // bound is the per-stream pending cap, not a privacy grant.
  schedule_follow_up: ["messaging"],
  // Listing / cancelling / updating follow-ups is the agent administering its
  // own scheduled participation in this stream — the same in-product class as
  // scheduling one, and scoped to the running turn's stream by the caller, so
  // it reads nothing beyond the follow-ups it created here.
  list_follow_ups: ["messaging"],
  cancel_follow_up: ["messaging"],
  update_follow_up: ["messaging"],
  // Maintaining the stream's own durable brief is in-product self-administration
  // (the agent curating the standing context of the stream it participates in),
  // not data egress or a workspace read. It rides the always-allowed `messaging`
  // class — a private scratchpad that grants no tools still lets its companion
  // keep the brief current, and the write is bounded by the 4k content cap and
  // the stream's own membership, not a privacy grant.
  update_stream_brief: ["messaging"],
  // Docs hosted on this stream are its working documents, like the brief: the
  // tools reach only the host's docs, authorized as the invoking user, so
  // nothing leaves the stream's own membership.
  read_doc: ["messaging"],
  edit_doc: ["messaging"],
  insert_block: ["messaging"],
  move_block: ["messaging"],
  delete_block: ["messaging"],
  set_doc_title: ["messaging"],
  create_doc: ["messaging"],
  // Delegating a task posts a hand-off card into this stream for the invoking
  // user's own local agent — in-product participation, like a reply that asks a
  // person to do something. The brief is compiled from context the turn already
  // holds, its refs are access-checked against the invoking user, and execution
  // happens on the user's machine with their credentials, so there is no data
  // egress beyond the stream itself. Rides the always-allowed `messaging` class.
  delegate_task: ["messaging"],
  // Delegating to a second model posts a card and a thread into this stream and
  // runs that model on the same workspace reach this turn already has — nothing
  // leaves the product, so it rides the always-allowed `messaging` class like
  // `delegate_task`. `report_back` is the persona posting its own summary into
  // the thread it is running in: a reply, by another name.
  start_subagent: ["messaging"],
  report_back: ["messaging"],
  // Bundled public product docs: reads no workspace or user data and sends
  // nothing out, so it rides the always-allowed class and a locked-down
  // scratchpad still lets the agent explain the app.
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
  // The sandbox takes workspace attachments in, so it needs the `workspace`
  // grant. Its internet access is not a category: the caller turns it off
  // unless the workspace setting AND this stream's policy both allow `web`.
  run_command: ["workspace"],
  describe_memo: ["workspace"],
  // Saving a memo is a write into the workspace knowledge layer — symmetric with
  // `describe_memo`'s read of it — so it takes the `workspace` grant: a scratchpad
  // that denies workspace tools opts out of the knowledge layer entirely (no memo
  // reads, no memo writes). This gates tool AVAILABILITY, not memo visibility: a
  // saved memo inherits its retrieval access from its source stream (INV-62) like
  // every other memo, and `save_memo` anchors it to the turn's own stream family
  // (service `sourceStreamIds`), so it is never retrievable wider than the stream
  // that produced it. (Passive capture is gated separately by memory_mode.)
  save_memo: ["workspace"],
  // The user's own preference rows are workspace-scoped user state, so this
  // takes the `workspace` grant like `save_memo` does for the knowledge layer:
  // a scratchpad that denies workspace tools opts out of settings changes too.
  // A dedicated `settings` category would be more precise, but the categories
  // are a user-facing picker, and one more checkbox is not worth the precision
  // until someone actually wants web-but-not-settings.
  update_user_settings: ["workspace"],

  // GitHub reads are public-web-class egress (a structured read_url), so they
  // ride the `web` grant as well as `github`.
  github_repos: ["github", "web"],
  github_commits: ["github", "web"],
  github_pulls: ["github", "web"],
  github_content: ["github", "web"],
  github_workflows: ["github", "web"],
  github_releases: ["github", "web"],
  github_issues: ["github", "web"],

  // Linear has no unauthenticated public surface — it never rides `web`.
  linear_list_issues: ["linear"],
  linear_get_issue: ["linear"],
  linear_list_projects: ["linear"],
  linear_get_project: ["linear"],
} as const satisfies Record<AgentToolName, readonly [ToolPrivacyCategory, ...ToolPrivacyCategory[]]>

/**
 * A tool-privacy policy is the set of allowed categories. `null`/`undefined`
 * means "no restriction" (the default, matching today's behavior); an array
 * restricts the agent to exactly those categories. `messaging` is always
 * allowed regardless — replies are not a privacy decision.
 */
export type ToolPrivacyPolicy = ToolPrivacyCategory[] | null

export function isToolCategoryAllowed(
  allowed: ToolPrivacyCategory[] | null | undefined,
  category: ToolPrivacyCategory
): boolean {
  if (category === "messaging") return true
  if (allowed === null || allowed === undefined) return true
  return allowed.includes(category)
}

/**
 * A tool is permitted when the policy allows ANY of its categories — so a
 * `web`-only policy still reaches the GitHub read tools (tagged `github` + `web`)
 * without granting raw `github`/`linear` access. `messaging` is always allowed;
 * a `null`/`undefined` policy allows everything.
 *
 * An EMPTY category set is also always allowed: it marks a conversation-local
 * tool that reads nothing beyond what the model already sees (e.g. the
 * enclave's in-process `read_attachment`, whose files ride the messages
 * themselves) — there is no egress or workspace read for a policy to gate.
 * Registered `AgentToolName`s never carry an empty set (the table below is
 * non-empty by test), so this case only arises for per-definition categories
 * on `AgentToolConfig`.
 */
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
