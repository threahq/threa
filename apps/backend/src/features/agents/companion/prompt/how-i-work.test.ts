import { describe, expect, test } from "bun:test"
import { AgentToolNames } from "@threahq/types"
import { WORKSPACE_RESEARCH_TOOL_NAME } from "../../tools"
import { buildHowIWorkSection, type SelfKnowledge } from "./how-i-work"

const ariadne = {
  name: "Ariadne",
  model: "openrouter:openai/gpt-6-luna",
  escalationModel: "openrouter:openai/gpt-5.6-terra",
}

const privateScratchpad: SelfKnowledge = {
  sealed: false,
  access: "user_full_access",
  memoryCapture: "on",
  subagentModel: null,
}

function capabilities(card: string): string[] {
  return card
    .split("What you can do:\n")[1]!
    .split("\n\n")[0]!
    .split("\n")
    .map((line) => line.replace(/^- /, ""))
}

describe("buildHowIWorkSection", () => {
  test("should list one line per capability among the tools wired this turn", () => {
    const card = buildHowIWorkSection(ariadne, privateScratchpad, [
      WORKSPACE_RESEARCH_TOOL_NAME,
      AgentToolNames.WEB_SEARCH,
      AgentToolNames.READ_URL,
      AgentToolNames.SCHEDULE_FOLLOW_UP,
      AgentToolNames.LIST_FOLLOW_UPS,
      AgentToolNames.UPDATE_USER_SETTINGS,
    ])

    expect(capabilities(card)).toEqual([
      "Research the workspace: messages, memos and files, within the reach described above.",
      "Search the web and read web pages.",
      "Schedule a follow-up: come back to this conversation at a set time and pick up where it left off.",
      "List scheduled follow-ups.",
      "Change the user's own settings (theme, date and time format, timezone, language, notifications, working hours) when they ask.",
    ])
    expect(card).toContain("including memories private to them")
    expect(card).toContain("Threa may rerun a reply that fails its checks on `openrouter:openai/gpt-5.6-terra`")
    expect(card).toContain("Memory capture is on here")
    expect(card).toContain("your earlier messages, tool calls and their results here are your own")
    expect(card).not.toContain("summaries of your earlier sessions")
  })

  test("should defer to the enclave's tools, drop escalation and mention no memos when sealed", () => {
    const card = buildHowIWorkSection(ariadne, { sealed: true }, [])

    expect(capabilities(card)).toEqual([
      "At most: search the web, read web pages, research the web, and read files shared in this scratchpad. Only the tools described further down are available this turn.",
    ])
    expect(card).toContain("end-to-end-encrypted scratchpad")
    expect(card).toContain(
      "What you see: the messages in this conversation and the files people share in it, nothing more. You don't watch"
    )
    expect(card).toContain(
      "Memory: Nothing said here becomes a memo, because the server can't read it. Between conversations you remember only through summaries of your earlier sessions in this stream."
    )
    expect(card).not.toContain("may rerun")
  })
})
