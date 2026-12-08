import { afterEach, describe, it, expect } from "vitest"
import { Editor } from "@tiptap/core"
import type { CommandArgumentInfo, CommandArgumentSuggestion } from "@threahq/types"
import { createEditorExtensions } from "../editor-extensions"
import {
  defersSelection,
  pickableArgs,
  resolveActiveArg,
  resolveArgSession,
  filterArgSuggestions,
} from "./use-command-arg-picker"
import type { CommandItem } from "./types"

const MODEL_SUGGESTIONS: CommandArgumentSuggestion[] = [
  { value: "anthropic/claude-opus-4", label: "Claude Opus 4" },
  { value: "anthropic/claude-sonnet-4", label: "Claude Sonnet 4" },
  { value: "openai/gpt-5", label: "GPT-5", description: "OpenAI flagship" },
]

const MODEL_COMMAND: CommandItem = {
  name: "model",
  description: "Switch the active model",
  args: [{ name: "model", required: true, suggestions: MODEL_SUGGESTIONS }],
}

describe("pickableArgs", () => {
  it("returns the command's arguments when one of them carries suggestions", () => {
    expect(pickableArgs(MODEL_COMMAND)?.map((arg) => arg.name)).toEqual(["model"])
  })

  it("never opens a picker for client-action commands (they insert no chip)", () => {
    const cmd: CommandItem = {
      name: "memo",
      description: "Search and embed a memo",
      clientActionId: "memo-search",
      args: [{ name: "anything", suggestions: MODEL_SUGGESTIONS }],
    }
    expect(pickableArgs(cmd)).toBeNull()
  })
})

describe("resolveActiveArg", () => {
  const CLAUDE_MODELS: CommandArgumentSuggestion[] = [{ value: "opus", label: "Opus" }]
  const PI_MODELS: CommandArgumentSuggestion[] = [{ value: "openai-codex/gpt-5.6-luna", label: "GPT-5.6 Luna" }]
  const SPAWN_ARGS: CommandArgumentInfo[] = [
    {
      name: "runtime",
      suggestions: [
        {
          value: "claude",
          label: "Claude Code",
          args: [
            { name: "/model", suggestions: CLAUDE_MODELS },
            { name: "/thinking", suggestions: [{ value: "low" }, { value: "high" }] },
          ],
        },
        {
          value: "pi",
          label: "Pi",
          args: [
            { name: "/model", suggestions: PI_MODELS },
            { name: "/thinking", suggestions: [{ value: "off" }, { value: "medium" }] },
          ],
        },
      ],
    },
    { name: "/model", suggestions: CLAUDE_MODELS },
    { name: "/thinking", suggestions: [{ value: "low" }, { value: "high" }] },
    { name: "name", required: true },
  ]

  it("opens on the positional argument before anything is typed", () => {
    const active = resolveActiveArg(SPAWN_ARGS, "")
    expect(active).toEqual({ arg: SPAWN_ARGS[0], query: "" })
  })

  it("arms a row as soon as the argument is filtered, and none before", () => {
    const armed = ["", "p", "pi ", "pi /mod", "pi /model ", "pi /model gpt"].map((text) => {
      const active = resolveActiveArg(SPAWN_ARGS, text)
      return [text, active ? !defersSelection(active) : null]
    })
    expect(armed).toEqual([
      ["", false],
      ["p", true],
      ["pi ", false],
      ["pi /mod", true],
      ["pi /model ", false],
      ["pi /model gpt", true],
    ])
  })

  it("offers the overrides themselves once the runtime is chosen", () => {
    expect(resolveActiveArg(SPAWN_ARGS, "pi ")?.arg.suggestions).toEqual([{ value: "/model" }, { value: "/thinking" }])
  })

  it("drops an override already given, and closes once every one is used", () => {
    expect(resolveActiveArg(SPAWN_ARGS, "pi /model opus ")?.arg.suggestions).toEqual([{ value: "/thinking" }])
    expect(resolveActiveArg(SPAWN_ARGS, "pi /model opus /thinking high ")).toBeNull()
  })

  it("never offers an override the runtime advertised no options for", () => {
    // What production actually sends while a runtime advertises no per-runtime
    // lists: `/model` and `/thinking` exist as arguments (the parser takes them)
    // but carry nothing to pick, so offering them opens an empty popover.
    const bare: CommandArgumentInfo[] = [
      { name: "runtime", suggestions: [{ value: "claude" }, { value: "pi" }] },
      { name: "/model", description: "Model for the spawned session" },
      { name: "/thinking", description: "Thinking level for the spawned session" },
      { name: "name", required: true },
    ]
    expect(resolveActiveArg(bare, "pi ")).toBeNull()
    expect(resolveActiveArg(bare, "pi /model ")).toBeNull()
    expect(resolveActiveArg(bare, "pi /mod")).toBeNull()
  })

  it("takes the overrides in either order, and filters each by its own word", () => {
    expect(resolveActiveArg(SPAWN_ARGS, "pi /thinking medi")).toEqual({
      arg: { name: "/thinking", suggestions: [{ value: "off" }, { value: "medium" }] },
      query: "medi",
    })
    expect(resolveActiveArg(SPAWN_ARGS, "pi /thinking high /model gpt")).toEqual({
      arg: { name: "/model", suggestions: PI_MODELS },
      query: "gpt",
    })
  })
})

describe("filterArgSuggestions", () => {
  it("matches on the human label, ranking it above fuzzy tail matches", () => {
    // "opus" is also an in-order subsequence of "anthropic/claude-sonnet-4",
    // so the fuzzy tier admits it — but only below the substring match.
    const values = filterArgSuggestions(MODEL_SUGGESTIONS, "opus").map((s) => s.value)
    expect(values[0]).toBe("anthropic/claude-opus-4")
    expect(values).toContain("anthropic/claude-sonnet-4")
    expect(values).not.toContain("openai/gpt-5")
  })
})

describe("resolveArgSession", () => {
  const SPAWN_ARGS: CommandArgumentInfo[] = [
    { name: "runtime", suggestions: [{ value: "claude" }] },
    { name: "/model", suggestions: [{ value: "opus" }] },
  ]
  const argsFor = (name: string) => (name === "spawn" ? SPAWN_ARGS : null)

  const editors: Editor[] = []

  afterEach(() => {
    while (editors.length) editors.pop()?.destroy()
  })

  function openWith(command: string | null, text = "") {
    const el = document.createElement("div")
    document.body.appendChild(el)
    const editor = new Editor({ element: el, extensions: createEditorExtensions({ placeholder: "x" }), content: "" })
    editor.on("destroy", () => el.remove())
    editors.push(editor)
    editor.view.dom.focus()
    editor.commands.focus()
    if (command) editor.commands.insertContent({ type: "slashCommand", attrs: { name: command } })
    for (const ch of text) editor.view.dispatch(editor.state.tr.insertText(ch))
    return editor
  }

  it("reads the text after the leading command chip", () => {
    const editor = openWith("spawn", " claude /model ")
    expect(resolveArgSession(editor, argsFor)?.text).toBe(" claude /model ")
  })

  it("reopens for a flag the caret returns to after a prompt is typed", () => {
    const editor = openWith("spawn", " claude /model opus write me a haiku")
    // Back to the end of the model already chosen, to correct it.
    editor.commands.setTextSelection(
      editor.state.doc.firstChild!.firstChild!.nodeSize + 1 + " claude /model opus".length
    )
    const session = resolveArgSession(editor, argsFor)
    expect(session && resolveActiveArg(session.args, session.text)).toEqual({
      arg: SPAWN_ARGS[1],
      query: "opus",
    })
  })

  it("has no session when the message opens with something other than a command", () => {
    const editor = openWith(null, "hello")
    expect(resolveArgSession(editor, argsFor)).toBeNull()
  })
})
