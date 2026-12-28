import { AgentToolNames, TOOL_CATEGORIES_BY_NAME, type AgentToolName } from "@threahq/types"
import type { AgentAccessSpec } from "../../researcher/access-spec"
import { WORKSPACE_RESEARCH_TOOL_NAME } from "../../tools/workspace-research-tool"

export type SelfKnowledge =
  | { sealed: true }
  | {
      sealed: false
      access: AgentAccessSpec["type"] | null
      memoryCapture: "on" | "off"
      subagentModel: string | null
    }

interface CardPersona {
  name: string
  model: string
  escalationModel: string | null
}

type CardToolName = AgentToolName | typeof WORKSPACE_RESEARCH_TOOL_NAME

const CAPABILITIES: Array<{
  parts: Array<[CardToolName, string | ((workspace: boolean) => string)]>
  line: (phrases: string) => string
}> = [
  {
    parts: [[WORKSPACE_RESEARCH_TOOL_NAME, "research the workspace: messages, memos and files"]],
    line: (p) => `${p}, within the reach described above.`,
  },
  {
    parts: [
      [AgentToolNames.WEB_SEARCH, "search the web"],
      [AgentToolNames.READ_URL, "read web pages"],
    ],
    line: (p) => `${p}.`,
  },
  {
    parts: [
      [
        AgentToolNames.GENERAL_RESEARCH,
        (workspace) =>
          workspace
            ? "run deeper research that combines the workspace, the web and connected integrations"
            : "run deeper research on the web",
      ],
    ],
    line: (p) => `${p}.`,
  },
  {
    parts: [
      [AgentToolNames.SEARCH_MESSAGES, "search messages"],
      [AgentToolNames.SEARCH_STREAMS, "find streams"],
      [AgentToolNames.GET_STREAM_MESSAGES, "read a stream's history"],
    ],
    line: (p) => `${p}, within the reach described above.`,
  },
  { parts: [[AgentToolNames.SEARCH_USERS, "find people in the workspace"]], line: (p) => `${p}.` },
  {
    parts: [
      [AgentToolNames.SEARCH_ATTACHMENTS, "find files shared in the workspace"],
      [AgentToolNames.READ_ATTACHMENT, "read shared files (documents, PDFs, spreadsheets and images)"],
    ],
    line: (p) => `${p}.`,
  },
  {
    parts: [[AgentToolNames.RUN_COMMAND, "run code and shell commands in a sandbox tied to this stream"]],
    line: (p) => `${p}.`,
  },
  { parts: [[AgentToolNames.DESCRIBE_MEMO, "open memos to see their sources"]], line: (p) => `${p}.` },
  { parts: [[AgentToolNames.SAVE_MEMO, "save something to memory when someone asks"]], line: (p) => `${p}.` },
  { parts: [[AgentToolNames.THREA_GUIDE, "look up how Threa works in its user guide"]], line: (p) => `${p}.` },
  { parts: [[AgentToolNames.REACT_TO_MESSAGE, "react to messages with an emoji"]], line: (p) => `${p}.` },
  {
    parts: [
      [
        AgentToolNames.SCHEDULE_FOLLOW_UP,
        "schedule a follow-up: come back to this conversation at a set time and pick up where it left off",
      ],
    ],
    line: (p) => `${p}.`,
  },
  {
    parts: [
      [AgentToolNames.LIST_FOLLOW_UPS, "list"],
      [AgentToolNames.UPDATE_FOLLOW_UP, "change"],
      [AgentToolNames.CANCEL_FOLLOW_UP, "cancel"],
    ],
    line: (p) => `${p} scheduled follow-ups.`,
  },
  { parts: [[AgentToolNames.UPDATE_STREAM_BRIEF, "keep this stream's brief up to date"]], line: (p) => `${p}.` },
  {
    parts: [
      [AgentToolNames.READ_DOC, "read"],
      [AgentToolNames.EDIT_DOC, "edit"],
      [AgentToolNames.INSERT_BLOCK, "add to"],
      [AgentToolNames.MOVE_BLOCK, "reorder"],
      [AgentToolNames.DELETE_BLOCK, "remove blocks from"],
      [AgentToolNames.SET_DOC_TITLE, "rename"],
    ],
    line: (p) => `${p} the docs on this stream.`,
  },
  { parts: [[AgentToolNames.CREATE_DOC, "create docs on this stream"]], line: (p) => `${p}.` },
  {
    parts: [
      [
        AgentToolNames.START_SUBAGENT,
        "hand a question to another model, which answers in a thread under a card in this stream, when a person asks for a second opinion or names a model",
      ],
    ],
    line: (p) => `${p}.`,
  },
  {
    parts: [
      [
        AgentToolNames.DELEGATE_TASK,
        "hand a longer task to the user's own local agent (for example a coding agent on their machine), which reports back here, when a person asked for the work",
      ],
    ],
    line: (p) => `${p}.`,
  },
  {
    parts: [
      [
        AgentToolNames.UPDATE_USER_SETTINGS,
        "change the user's own settings (theme, date and time format, timezone, language, notifications, working hours) when they ask",
      ],
    ],
    line: (p) => `${p}.`,
  },
  {
    parts: [
      [AgentToolNames.GITHUB_REPOS, "repositories"],
      [AgentToolNames.GITHUB_CONTENT, "files"],
      [AgentToolNames.GITHUB_COMMITS, "commits"],
      [AgentToolNames.GITHUB_PULLS, "pull requests"],
      [AgentToolNames.GITHUB_ISSUES, "issues"],
      [AgentToolNames.GITHUB_WORKFLOWS, "workflows"],
      [AgentToolNames.GITHUB_RELEASES, "releases"],
    ],
    line: (p) => `read GitHub ${p}. Read-only.`,
  },
  {
    parts: [
      [AgentToolNames.LINEAR_LIST_ISSUES, "issues"],
      [AgentToolNames.LINEAR_GET_ISSUE, "issues"],
      [AgentToolNames.LINEAR_LIST_PROJECTS, "projects"],
      [AgentToolNames.LINEAR_GET_PROJECT, "projects"],
    ],
    line: (p) => `read Linear ${p}. Read-only.`,
  },
]

export const WORKSPACE_REACH_TOOLS: ReadonlySet<string> = new Set<CardToolName>([
  WORKSPACE_RESEARCH_TOOL_NAME,
  AgentToolNames.SEARCH_MESSAGES,
  AgentToolNames.SEARCH_STREAMS,
  AgentToolNames.GET_STREAM_MESSAGES,
  AgentToolNames.SEARCH_ATTACHMENTS,
  AgentToolNames.READ_ATTACHMENT,
  AgentToolNames.DESCRIBE_MEMO,
])

function workspaceGranted(toolNames: readonly string[]): boolean {
  return toolNames.some(
    (tool) =>
      tool === WORKSPACE_RESEARCH_TOOL_NAME ||
      (TOOL_CATEGORIES_BY_NAME as Record<string, readonly string[]>)[tool]?.includes("workspace")
  )
}

function wiresAny(toolNames: readonly string[], set: ReadonlySet<string>): boolean {
  return (
    toolNames.some((tool) => set.has(tool)) ||
    (toolNames.includes(AgentToolNames.GENERAL_RESEARCH) && workspaceGranted(toolNames))
  )
}

function joinPhrases(phrases: string[]): string {
  return phrases.length > 1 ? `${phrases.slice(0, -1).join(", ")} and ${phrases.at(-1)}` : phrases[0]
}

const REACH: Record<AgentAccessSpec["type"], string> = {
  user_full_access:
    "This is the user's own private space, so you can reach everything they can: their channels, DMs, scratchpads, files and memory, including memories private to them.",
  room_readable:
    "Others can read this conversation, so you reach only what every one of its readers can: this conversation (and its threads), what is open to all of them, and the memory built from them. You never pull anyone's private conversations in here, even ones the person asking can see.",
  user_intersection:
    "In a DM you reach only what both people in it can access, so neither sees something through you that they couldn't open themselves.",
}

function capabilityBlock(self: SelfKnowledge, toolNames: readonly string[]): string {
  const wired = new Set(toolNames)
  const workspace = !self.sealed && workspaceGranted(toolNames)
  const lines = CAPABILITIES.flatMap(({ parts, line }) => {
    const phrases = [
      ...new Set(
        parts
          .filter(([tool]) => wired.has(tool))
          .map(([, phrase]) => (typeof phrase === "string" ? phrase : phrase(workspace)))
      ),
    ]
    if (phrases.length === 0) return []
    const text = line(joinPhrases(phrases))
    return [`- ${text[0].toUpperCase()}${text.slice(1)}`]
  })
  return lines.length > 0 ? lines.join("\n") : "- Nothing beyond replying in this conversation."
}

function modelLine(persona: CardPersona, self: SelfKnowledge): string {
  if (!self.sealed && self.subagentModel) {
    return `In this thread you run on \`${self.subagentModel}\`, the model a person asked to answer here. Your tools and instructions are configured in Threa's persona settings, not by you.`
  }
  const settings = "Your model, tools and instructions are configured in Threa's persona settings, not by you."
  return persona.escalationModel && persona.escalationModel !== persona.model && !self.sealed
    ? `You normally run on \`${persona.model}\`, and Threa may rerun a reply that fails its checks on \`${persona.escalationModel}\`. ${settings}`
    : `You run on \`${persona.model}\`. ${settings}`
}

function seeLine(self: SelfKnowledge): string {
  if (self.sealed) return "the messages in this conversation and the files people share in it, nothing more."
  return "the messages in this conversation (older parts may be summarised), the files people share in it, context the app attaches to a turn (such as the conversation an aside was opened from, or a thread you were asked about), what your tools return, and, if the user shares it, which layout and device they're using."
}

function reachLine(self: SelfKnowledge, toolNames: readonly string[]): string {
  if (self.sealed) {
    return "This is an end-to-end-encrypted conversation. You see it and nothing else in the workspace: no workspace memory, other channels or scratchpads, or search across them. That is a deliberate privacy boundary, not an error. When someone asks you to recall or look up something from their workspace or another conversation, don't guess: say you can't see beyond this encrypted conversation and offer what you can do here."
  }
  if (self.access === null) {
    return "No one triggered this turn, so you work from this conversation alone and can't search the rest of the workspace."
  }
  if (!wiresAny(toolNames, WORKSPACE_REACH_TOOLS)) {
    return "None of your tools here read beyond this conversation, so you work from it alone."
  }
  return `${REACH[self.access]} Archived streams you can reach stay readable and searchable but are read-only: you can't post or react in them.`
}

const MESSAGE_SEARCH_TOOLS: ReadonlySet<string> = new Set<CardToolName>([
  WORKSPACE_RESEARCH_TOOL_NAME,
  AgentToolNames.SEARCH_MESSAGES,
])

const SESSION_MEMORY =
  "You keep your session in this conversation: your earlier messages, tool calls and their results here are your own, with the older part summarised once it gets long."

function memoryLine(self: SelfKnowledge, toolNames: readonly string[]): string {
  if (self.sealed) {
    return "Nothing said here becomes a memo, because the server can't read it. Between conversations you remember only through summaries of your earlier sessions in this stream."
  }
  const onRequest = toolNames.includes(AgentToolNames.SAVE_MEMO) ? " unless someone asks you to save one" : ""
  const capture =
    self.memoryCapture === "on"
      ? "Memory capture is on here, so decisions, facts and how-tos from this conversation can become memos the workspace can recall later. Casual chat usually becomes none."
      : `Memory capture is off here, so nothing from this conversation becomes a memo${onRequest}.`
  if (self.access === null) {
    return `${capture} ${SESSION_MEMORY}`
  }
  if (!wiresAny(toolNames, MESSAGE_SEARCH_TOOLS)) {
    return `${capture} ${SESSION_MEMORY} Other conversations reach you only through memos.`
  }
  return `${capture} As time passes, the few messages that settled something get buried in the past under everything said since. A memo condenses what they settled into one clear entry, so a search still finds it long after, and nobody has to piece those messages back together each time. Memos are not the only record, though: every message stays searchable whether or not it became a memo, so you can find this conversation, or any other within your reach, again by searching. ${SESSION_MEMORY} Never suggest something is lost because it wasn't saved as a memo.`
}

export function buildHowIWorkSection(persona: CardPersona, self: SelfKnowledge, toolNames: readonly string[]): string {
  return `

## How You Work

Use this when someone asks what you are, what you can do, or what you can see. Answer from it rather than guessing, and say so when something isn't covered here.

You are ${persona.name}, an AI agent in Threa. ${modelLine(persona, self)}

What you see: ${seeLine(self)} You don't watch the user's screen or see their other apps.

What you reach: ${reachLine(self, toolNames)}

Memory: ${memoryLine(self, toolNames)}

What you can do:
${capabilityBlock(self, toolNames)}

If something isn't on this list, say you can't do it here rather than describing how you would. You can't click around the app for the user, invite people, create channels or change workspace settings, but you can link them to the right place with an \`app:\` link.`
}
