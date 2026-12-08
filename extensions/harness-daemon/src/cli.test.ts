import { expect, test } from "bun:test"
import { parseSpawn } from "./cli"

test("--cwd together with --repo, --branch or --base is refused at parse time", () => {
  // --cwd provisions nothing, so there is nothing to create a branch off and
  // nothing to create it in. Accepting both would silently ignore one.
  for (const [flag, value] of [
    ["--repo", "/somewhere"],
    ["--branch", "feature/x"],
    ["--base", "origin/main"],
  ]) {
    expect(() => parseSpawn(["claude", "--name", "a", "--cwd", "/tmp", flag!, value!])).toThrow(
      new RegExp(`--cwd provisions nothing.*\\${flag}`)
    )
  }
})

test("--attach and --anchor together parse into attach", () => {
  const options = parseSpawn(["claude", "--name", "a", "--attach", "stream_root", "--anchor", "msg_anchor"])
  expect(options.attach).toEqual({ rootStreamId: "stream_root", anchorId: "msg_anchor" })
})

test("--attach without --anchor dies naming the missing flag", () => {
  expect(() => parseSpawn(["claude", "--name", "a", "--attach", "stream_root"])).toThrow(
    "--attach requires --anchor <anchor-id>"
  )
})

test("--thinking is validated against the spawned runtime's own launch flag", () => {
  expect(parseSpawn(["pi", "--name", "a", "--thinking", "minimal"]).thinking).toBe("minimal")
  // `minimal` is a pi level and `ultracode` a Claude TUI-only /effort step; neither reaches `claude --effort`.
  expect(() => parseSpawn(["claude", "--name", "a", "--thinking", "minimal"])).toThrow(
    "--thinking for claude must be one of: low, medium, high, xhigh, max"
  )
  expect(() => parseSpawn(["claude", "--name", "a", "--thinking", "ultracode"])).toThrow("--thinking for claude")
})

test("a --model that reads as an option is refused, so the launch it names parses back", () => {
  expect(() => parseSpawn(["pi", "--name", "a", "--cwd", "/tmp", "--model", "-x"])).toThrow(/--model must name a model/)
})
