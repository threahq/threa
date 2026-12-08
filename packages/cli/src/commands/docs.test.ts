import { afterEach, expect, spyOn, test } from "bun:test"
import { run } from "../cli"
import { fetchByPath, jsonResponse, TEST_CONFIG } from "../test-support"

const fetchSpy = spyOn(globalThis, "fetch")

afterEach(() => {
  fetchSpy.mockReset()
})

const STREAMS_LIST = "/api/v1/workspaces/ws_1/streams"
const DOCS = "/api/v1/workspaces/ws_1/docs"

function errorCode(result: { stderr: string }): string {
  return (JSON.parse(result.stderr) as { code: string }).code
}

function lastCall(): { method?: string; url: URL; body: unknown } {
  const call = fetchSpy.mock.calls.at(-1)!
  const init = call[1] as RequestInit
  return {
    method: init.method,
    url: new URL(String(call[0])),
    body: init.body ? JSON.parse(String(init.body)) : undefined,
  }
}

test("docs edit pairs --old/--new by position and confines both to --block", async () => {
  fetchSpy.mockResolvedValue(
    jsonResponse(200, { data: { id: "stream_d1", title: "Plan", seq: 4, touchedBlockIds: ["blk_1"], markdown: "x" } })
  )

  const result = await run(
    [
      "docs",
      "edit",
      "stream_d1",
      "--reason",
      "fix typos",
      "--old",
      "a",
      "--new",
      "b",
      "--old",
      "c",
      "--new",
      "d",
      "--block",
      "blk_1",
      "-o",
      "text",
    ],
    { config: TEST_CONFIG }
  )

  expect(result.exitCode).toBe(0)
  const call = lastCall()
  expect({ method: call.method, path: call.url.pathname, body: call.body }).toEqual({
    method: "POST",
    path: `${DOCS}/stream_d1/edits`,
    body: {
      reason: "fix typos",
      edits: [
        { blockId: "blk_1", old: "a", new: "b" },
        { blockId: "blk_1", old: "c", new: "d" },
      ],
    },
  })
  expect(result.stdout).toContain("edited stream_d1 seq 4: 1 block(s)")
})

test("docs edit with mismatched --old/--new counts is a usage error before any HTTP", async () => {
  const result = await run(["docs", "edit", "stream_d1", "--reason", "r", "--old", "a", "--old", "c", "--new", "b"], {
    config: TEST_CONFIG,
  })

  expect(result.exitCode).toBe(2)
  expect(errorCode(result)).toBe("USAGE")
  expect(fetchSpy).not.toHaveBeenCalled()
})

interface FakeBlock {
  id: string
  markdown: string
}

function fakeDoc(blocks: FakeBlock[], options: { onEdit?: (attempt: number) => Response | undefined } = {}) {
  const edits: { blockId: string; old: string; new: string }[] = []
  let attempt = 0
  fetchSpy.mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === `${DOCS}/stream_d1` && (init?.method ?? "GET") === "GET") {
      const markdown = blocks.map((b) => `<!-- ${b.id} -->\n${b.markdown}`).join("\n\n")
      return jsonResponse(200, { data: { id: "stream_d1", seq: 1, markdown } })
    }
    if (path === `${DOCS}/stream_d1/edits`) {
      const override = options.onEdit?.(attempt++)
      if (override) return override
      const body = JSON.parse(String(init!.body)) as { edits: { blockId: string; old: string; new: string }[] }
      const [edit] = body.edits
      edits.push(edit!)
      const block = blocks.find((b) => b.id === edit!.blockId)!
      block.markdown = block.markdown.replace(edit!.old, edit!.new)
      return jsonResponse(200, { data: { id: "stream_d1", seq: 2, touchedBlockIds: [block.id] } })
    }
    return jsonResponse(404, { error: "not found" })
  }) as unknown as typeof fetch)
  return { blocks, edits }
}

function check(args: string[]) {
  return run(["docs", "check", "stream_d1", "--reason", "done", ...args], { config: TEST_CONFIG })
}

test("docs check ticks the item by rewriting its whole block", async () => {
  const doc = fakeDoc([{ id: "blk_1", markdown: "- [ ] Write spec\n- [ ] Ship it" }])

  const result = await check(["--item", "Ship it", "-o", "text"])

  expect(result.exitCode).toBe(0)
  expect({ edits: doc.edits, markdown: doc.blocks[0]!.markdown }).toEqual({
    edits: [{ blockId: "blk_1", old: "- [ ] Write spec\n- [ ] Ship it", new: "- [ ] Write spec\n- [x] Ship it" }],
    markdown: "- [ ] Write spec\n- [x] Ship it",
  })
  expect(result.stdout).toContain("updated (blk_1): - [x] Ship it")
})

test("docs check on duplicate items without --nth lists every match", async () => {
  const doc = fakeDoc([
    { id: "blk_1", markdown: "- [ ] Review" },
    { id: "blk_2", markdown: "Phase two\n\n- [ ] Review" },
  ])

  const result = await check(["--item", "Review"])

  expect(result.exitCode).toBe(1)
  const error = JSON.parse(result.stderr) as { code: string; details: unknown }
  expect({ code: error.code, details: error.details }).toEqual({
    code: "DOC_TASK_AMBIGUOUS",
    details: {
      matches: [
        { blockId: "blk_1", nth: 1, line: "- [ ] Review" },
        { blockId: "blk_2", nth: 2, line: "- [ ] Review" },
      ],
    },
  })
  expect(doc.edits).toEqual([])
})

test("docs check --nth 2 ticks the second duplicate only", async () => {
  const doc = fakeDoc([{ id: "blk_1", markdown: "- [ ] Review\n- [ ] Merge\n- [ ] Review" }])

  const result = await check(["--item", "Review", "--nth", "2"])

  expect(result.exitCode).toBe(0)
  expect(doc.blocks[0]!.markdown).toBe("- [ ] Review\n- [ ] Merge\n- [x] Review")
})

test("docs check picks the exact item, not a longer one sharing its prefix", async () => {
  const doc = fakeDoc([{ id: "blk_1", markdown: "- [ ] foo bar\n- [ ] foo" }])

  const result = await check(["--item", "foo"])

  expect(result.exitCode).toBe(0)
  expect(doc.blocks[0]!.markdown).toBe("- [ ] foo bar\n- [x] foo")
})

test("docs check re-reads and retries once when the block moved between read and write", async () => {
  const blocks = [{ id: "blk_1", markdown: "- [ ] Ship it" }]
  const doc = fakeDoc(blocks, {
    onEdit: (attempt) => {
      if (attempt > 0) return undefined
      blocks[0]!.markdown = "- [ ] Write spec\n- [ ] Ship it"
      return jsonResponse(409, { error: "moved", code: "DOC_EDIT_TEXT_NOT_FOUND" })
    },
  })

  const result = await check(["--item", "Ship it"])

  expect(result.exitCode).toBe(0)
  expect({ edits: doc.edits, markdown: blocks[0]!.markdown }).toEqual({
    edits: [{ blockId: "blk_1", old: "- [ ] Write spec\n- [ ] Ship it", new: "- [ ] Write spec\n- [x] Ship it" }],
    markdown: "- [ ] Write spec\n- [x] Ship it",
  })
})

test("docs check skips a task-shaped line inside a fenced code block", async () => {
  const doc = fakeDoc([{ id: "blk_1", markdown: "- [ ] Ship it\n  ```md\n  - [ ] Ship it\n  ```" }])

  const result = await check(["--item", "Ship it"])

  expect(result.exitCode).toBe(0)
  expect(doc.blocks[0]!.markdown).toBe("- [x] Ship it\n  ```md\n  - [ ] Ship it\n  ```")
})

test("docs move resolves --to #slug and posts the target stream id", async () => {
  fetchSpy.mockImplementation(
    fetchByPath((path) =>
      path === STREAMS_LIST
        ? jsonResponse(200, { data: [{ id: "stream_des", slug: "design" }], hasMore: false })
        : jsonResponse(200, { data: { id: "stream_d1", hostStreamId: "stream_des", title: null, seq: 3 } })
    )
  )

  const result = await run(["docs", "move", "stream_d1", "--to", "#design", "-o", "text"], { config: TEST_CONFIG })

  expect(result.exitCode).toBe(0)
  const call = lastCall()
  expect({ method: call.method, path: call.url.pathname, body: call.body, stdout: result.stdout.trim() }).toEqual({
    method: "POST",
    path: `${DOCS}/stream_d1/move`,
    body: { toStreamId: "stream_des" },
    stdout: "moved stream_d1 to stream_des",
  })
})

test("docs move needs exactly one of --to or --top-level, before any HTTP", async () => {
  const codes = await Promise.all(
    [
      ["docs", "move", "stream_d1"],
      ["docs", "move", "stream_d1", "--to", "stream_1", "--top-level"],
    ].map(async (argv) => {
      const result = await run(argv, { config: TEST_CONFIG })
      return [result.exitCode, errorCode(result)]
    })
  )

  expect(codes).toEqual([
    [2, "USAGE"],
    [2, "USAGE"],
  ])
  expect(fetchSpy).not.toHaveBeenCalled()
})
