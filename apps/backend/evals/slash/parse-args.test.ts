import { describe, it, expect } from "bun:test"
import { parseEvalCommand, EvalCommandError } from "./parse-args"

describe("parseEvalCommand", () => {
  it("passes through all supported flags in canonical order", () => {
    const parsed = parseEvalCommand(
      "/eval -s memo-classifier -c a-1,b_2 -m openrouter:openai/gpt-5.4-mini -r 6 -p 4 -t 0.2 --min-pass-rate 0.8"
    )
    expect(parsed.args).toEqual([
      "-s",
      "memo-classifier",
      "-c",
      "a-1,b_2",
      "-m",
      "openrouter:openai/gpt-5.4-mini",
      "-r",
      "6",
      "-p",
      "4",
      "-t",
      "0.2",
      "--min-pass-rate",
      "0.8",
    ])
  })

  it("rejects a body that does not start with /eval", () => {
    expect(() => parseEvalCommand("/evaluate now")).toThrow(EvalCommandError)
    expect(() => parseEvalCommand("hello")).toThrow(EvalCommandError)
  })

  it("rejects an unknown flag rather than silently dropping it", () => {
    expect(() => parseEvalCommand("/eval --danger rm")).toThrow(/Unknown argument/)
  })

  it("rejects shell-injection characters in values", () => {
    expect(() => parseEvalCommand("/eval -c a;rm-rf")).toThrow(EvalCommandError)
    expect(() => parseEvalCommand("/eval -m evil$(whoami)")).toThrow(EvalCommandError)
    expect(() => parseEvalCommand("/eval -c `id`")).toThrow(EvalCommandError)
  })
})
