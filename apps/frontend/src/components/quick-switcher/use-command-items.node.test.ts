import { describe, it, expect } from "vitest"
import { FileText } from "@/components/icons"
import { commands, type Command } from "./commands"
import { rankGroups } from "./use-command-items"
import { draftStreamCommands } from "./stream-commands"

function makeCommand(overrides: Partial<Command> & Pick<Command, "id" | "label">): Command {
  return { icon: FileText, action: () => {}, ...overrides }
}

const rankCommands = (candidates: Command[], query: string) => rankGroups(query, [candidates])[0]

describe("ranking one group", () => {
  it("ranks a label match above an earlier-defined keyword-only match", () => {
    const todo = makeCommand({ id: "add-todo", label: "Add To-do", keywords: ["saved", "task"] })
    const saved = makeCommand({ id: "view-saved", label: "View Saved", keywords: ["bookmark"] })
    const ranked = rankCommands([todo, saved], "saved")
    expect(ranked.map((c) => c.id)).toEqual(["view-saved", "add-todo"])
  })

  it("ranks real palette commands by where the match landed", () => {
    const ranked = rankCommands(commands, "note")
    const quickNoteIndex = ranked.findIndex((c) => c.id === "new-quick-note")
    const scratchpadIndex = ranked.findIndex((c) => c.id === "new-scratchpad")
    expect(quickNoteIndex).toBeGreaterThanOrEqual(0)
    expect(scratchpadIndex).toBeGreaterThanOrEqual(0)
    expect(quickNoteIndex).toBeLessThan(scratchpadIndex)
  })
})

describe("rankGroups", () => {
  it("drops guessed matches from every group once any group holds a real one", () => {
    const [contextual, global] = rankGroups("drafts", [draftStreamCommands, commands])
    expect(contextual).toEqual([])
    expect(global[0]?.id).toBe("view-drafts")
  })

  it("keeps guessed matches when no group holds a real one", () => {
    const typo = makeCommand({ id: "view-drafts", label: "View Drafts", keywords: ["draft"] })
    const [only] = rankGroups("drfats", [[typo]])
    expect(only.map((c) => c.id)).toEqual(["view-drafts"])
  })
})
