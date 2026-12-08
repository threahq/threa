import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  clearHarnessLink,
  harnessLinksDir,
  markHarnessLinkWoundDown,
  readHarnessLinks,
  recordHarnessLink,
} from "./harness-links"

let dir: string
const previous = process.env.THREA_HARNESS_LINKS_DIR

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "harness-links-")), "links")
  process.env.THREA_HARNESS_LINKS_DIR = dir
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  if (previous === undefined) delete process.env.THREA_HARNESS_LINKS_DIR
  else process.env.THREA_HARNESS_LINKS_DIR = previous
})

const link = (overrides: Partial<Parameters<typeof recordHarnessLink>[0]> = {}) => ({
  runtimeKind: "claude-code-channel",
  runtimeSessionId: "ccs-abc",
  instanceId: "cc-abc",
  rootStreamId: "stream_root",
  worktree: "/repo/threa.feature",
  ...overrides,
})

describe("harness link registry", () => {
  test("records a link and reads it back, then clears it", () => {
    recordHarnessLink(link())

    const [recorded] = readHarnessLinks()
    expect(recorded).toMatchObject({
      runtimeKind: "claude-code-channel",
      runtimeSessionId: "ccs-abc",
      rootStreamId: "stream_root",
      worktree: "/repo/threa.feature",
      pid: process.pid,
    })

    clearHarnessLink("ccs-abc")
    expect(readHarnessLinks()).toEqual([])
  })

  test("one file per session, so concurrent runtimes never lose each other's records", () => {
    recordHarnessLink(link())
    recordHarnessLink(link({ runtimeSessionId: "pi-1", runtimeKind: "pi-local", worktree: "/repo/threa.other" }))

    expect(
      readHarnessLinks()
        .map((l) => l.runtimeSessionId)
        .sort()
    ).toEqual(["ccs-abc", "pi-1"])

    // Clearing one leaves the other intact — the failure a shared JSON document would have.
    clearHarnessLink("ccs-abc")
    expect(readHarnessLinks().map((l) => l.runtimeSessionId)).toEqual(["pi-1"])
  })

  test("a new session in the same worktree supersedes the previous record", () => {
    // Worktree paths are stable per feature name and get reused. A record left
    // by a crashed runtime would otherwise point a reaper at that directory
    // using the OLD session's root stream, while a live session occupies it.
    recordHarnessLink(link({ runtimeSessionId: "ccs-old", rootStreamId: "stream_old" }))
    recordHarnessLink(link({ runtimeSessionId: "ccs-new", rootStreamId: "stream_new" }))

    expect(readHarnessLinks()).toMatchObject([{ runtimeSessionId: "ccs-new", rootStreamId: "stream_new" }])
  })

  test("a record for a different worktree is left alone", () => {
    recordHarnessLink(link({ runtimeSessionId: "ccs-a" }))
    recordHarnessLink(link({ runtimeSessionId: "ccs-b", worktree: "/repo/threa.other" }))

    expect(
      readHarnessLinks()
        .map((l) => l.runtimeSessionId)
        .sort()
    ).toEqual(["ccs-a", "ccs-b"])
  })

  test("a malformed or half-written file is skipped, never fatal", () => {
    recordHarnessLink(link())
    mkdirSync(harnessLinksDir(), { recursive: true })
    writeFileSync(join(harnessLinksDir(), "broken.json"), "{ not json")
    writeFileSync(join(harnessLinksDir(), "partial.json"), JSON.stringify({ runtimeSessionId: "x" }))

    expect(readHarnessLinks().map((l) => l.runtimeSessionId)).toEqual(["ccs-abc"])
  })

  test("a session id that would escape the directory is refused", () => {
    recordHarnessLink(link({ runtimeSessionId: "../escape" }))
    recordHarnessLink(link({ runtimeSessionId: "" }))

    expect(readHarnessLinks()).toEqual([])
  })

  test("marking a wind-down keeps the record findable and preserves its fields", () => {
    // Clearing it here instead would strand the worktree: harnessd does the
    // pushing and the removal, and the record is how it finds the worktree.
    recordHarnessLink(link())

    markHarnessLinkWoundDown("ccs-abc")

    const [marked] = readHarnessLinks()
    expect(marked).toMatchObject({
      runtimeSessionId: "ccs-abc",
      rootStreamId: "stream_root",
      worktree: "/repo/threa.feature",
    })
    expect(typeof marked?.windDownRequestedAt).toBe("string")
  })
})
