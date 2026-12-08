import { describe, expect, it, mock } from "bun:test"
import type { DocAgentWriteResult } from "../../docs"
import {
  createCreateDocTool,
  createEditDocTool,
  createInsertBlockTool,
  createReadDocTool,
  createSetDocTitleTool,
} from "./doc-tools"
import type { DocToolDeps } from "./tool-deps"

const EXEC_OPTS = { toolCallId: "call_1" }
const DOC = "stream_doc1"
const BLK = "blk_01JZ0000000000000000000000"
const SUMMARY = { hostStreamId: "stream_host", seq: 3, createdAt: new Date("2026-10-26T08:00:00Z") }

function deps(overrides: Partial<DocToolDeps> = {}): DocToolDeps {
  const unexpected = async (): Promise<never> => {
    throw new Error("unexpected call")
  }
  return {
    listDocs: unexpected,
    readDoc: unexpected,
    editDoc: unexpected,
    insertBlock: unexpected,
    moveBlock: unexpected,
    deleteBlock: unexpected,
    setTitle: unexpected,
    createDoc: unexpected,
    ...overrides,
  }
}

const applied: DocAgentWriteResult = {
  status: "applied",
  docId: DOC,
  title: "Rotation tracker",
  seq: 7,
  touchedBlockIds: [BLK],
  markdown: `<!-- ${BLK} -->\n- [x] AWS key revoked`,
}

describe("read_doc", () => {
  it("lists the host's docs when called without a docId", async () => {
    const tool = createReadDocTool(
      deps({
        listDocs: async () => ({
          status: "ok",
          docs: [
            { ...SUMMARY, docId: DOC, title: "Rotation tracker" },
            { ...SUMMARY, docId: "stream_doc2", title: null },
          ],
        }),
      })
    )
    const result = await tool.config.execute({}, EXEC_OPTS)
    expect(result.output).toBe("Docs on this stream:\n- stream_doc1: Rotation tracker\n- stream_doc2: Untitled")
  })

  it("returns title, seq and marker-annotated markdown for one doc", async () => {
    const readDoc = mock(async () => ({
      status: "ok" as const,
      ...SUMMARY,
      docId: DOC,
      title: "Rotation tracker",
      seq: 3,
      markdown: `<!-- ${BLK} -->\n# Keys`,
    }))
    const tool = createReadDocTool(deps({ readDoc }))
    const result = await tool.config.execute({ docId: DOC }, EXEC_OPTS)
    expect({ calls: readDoc.mock.calls, output: result.output }).toEqual({
      calls: [[{ docId: DOC }] as never],
      output: `Doc stream_doc1 "Rotation tracker" (seq 3):\n\n<!-- ${BLK} -->\n# Keys`,
    })
  })
})

describe("edit_doc", () => {
  const INPUT = {
    docId: DOC,
    reason: "marked the AWS key revoked",
    edits: [{ old: "[ ] AWS key", new: "[x] AWS key" }],
  }

  it("passes the edits through and shows the changed blocks", async () => {
    const editDoc = mock(async () => applied)
    const tool = createEditDocTool(deps({ editDoc }))
    const result = await tool.config.execute(INPUT, EXEC_OPTS)
    expect({ calls: editDoc.mock.calls, output: result.output }).toEqual({
      calls: [[INPUT] as never],
      output: `Applied to doc stream_doc1 "Rotation tracker" (seq 7). Changed blocks:\n\n<!-- ${BLK} -->\n- [x] AWS key revoked`,
    })
    expect(tool.config.trace.effects?.(INPUT, result)).toEqual([
      { kind: "doc", target: DOC, label: "Rotation tracker" },
    ])
  })

  it("names the refusal, the failing edit, and hands back the scope's current text", async () => {
    const tool = createEditDocTool(
      deps({
        editDoc: async () => ({
          status: "edit_refused",
          refusal: { reason: "ambiguous", editIndex: 0, scope: { markdown: `<!-- ${BLK} -->\nkey key` } },
        }),
      })
    )
    const result = await tool.config.execute(INPUT, EXEC_OPTS)
    expect(result.output).toBe(
      `Refused (ambiguous at edits[0]): \`old\` matches more than one place; use a longer anchor or a blockId. Nothing was written. Current text of the doc:\n\n<!-- ${BLK} -->\nkey key`
    )
    expect(tool.config.trace.effects?.(INPUT, result)).toEqual([])
  })

  it("explains access refusals by their cause and invalid results, without effects", async () => {
    const outputs: string[] = []
    for (const outcome of [
      { status: "not_found" },
      { status: "refused", code: "not_a_member" },
      { status: "refused", code: "archived" },
      { status: "refused", code: "forbidden", detail: "SOME_CODE" },
      { status: "invalid" },
    ] as DocAgentWriteResult[]) {
      const tool = createEditDocTool(deps({ editDoc: async () => outcome }))
      const result = await tool.config.execute(INPUT, EXEC_OPTS)
      expect(tool.config.trace.effects?.(INPUT, result)).toEqual([])
      outputs.push(result.output)
    }
    expect(outputs).toEqual([
      "Doc not found: it is not one of this stream's docs. Call read_doc without a docId to list them. Nothing was written.",
      "Refused (not_a_member): the person who asked may not edit this doc. Nothing was written.",
      "Refused (archived): the doc is archived. Nothing was written.",
      "Refused (forbidden): the server refused it (SOME_CODE). Nothing was written.",
      "Refused: the result would not be a valid doc. Nothing was written.",
    ])
  })
})

describe("block tools", () => {
  it("insert_block forwards after/markdown and declares the doc effect", async () => {
    const insertBlock = mock(async () => applied)
    const tool = createInsertBlockTool(deps({ insertBlock }))
    const input = { docId: DOC, reason: "added GitHub row", after: "start", markdown: "New" }
    const result = await tool.config.execute(input, EXEC_OPTS)
    expect({ calls: insertBlock.mock.calls, effects: tool.config.trace.effects?.(input, result) }).toEqual({
      calls: [[input] as never],
      effects: [{ kind: "doc", target: DOC, label: "Rotation tracker" }],
    })
  })
})

describe("set_doc_title", () => {
  const INPUT = { docId: DOC, title: "Key rotation" }

  it("passes docId and title on, and labels the effect with the new title", async () => {
    const setTitle = mock(async () => ({ status: "applied" as const, docId: DOC, title: "Key rotation" }))
    const tool = createSetDocTitleTool(deps({ setTitle }))
    const result = await tool.config.execute(INPUT, EXEC_OPTS)
    expect({
      calls: setTitle.mock.calls,
      output: result.output,
      effects: tool.config.trace.effects?.(INPUT, result),
    }).toEqual({
      calls: [[{ docId: DOC, title: "Key rotation" }] as never],
      output: 'Retitled doc stream_doc1 "Key rotation".',
      effects: [{ kind: "doc", target: DOC, label: "Key rotation" }],
    })
  })
})

describe("create_doc", () => {
  it("shows the created body and declares the new doc", async () => {
    const createDoc = mock(async () => ({
      status: "created" as const,
      ...SUMMARY,
      docId: "stream_new",
      title: "Plan",
      seq: 1,
      markdown: `<!-- ${BLK} -->\n# Plan`,
    }))
    const tool = createCreateDocTool(deps({ createDoc }))
    const input = { reason: "started the plan", title: "Plan", markdown: "# Plan" }
    const result = await tool.config.execute(input, EXEC_OPTS)
    expect({
      calls: createDoc.mock.calls,
      output: result.output,
      effects: tool.config.trace.effects?.(input, result),
    }).toEqual({
      calls: [[input] as never],
      output: `Created doc stream_new "Plan" (seq 1):\n\n<!-- ${BLK} -->\n# Plan`,
      effects: [{ kind: "doc", target: "stream_new", label: "Plan" }],
    })
  })

  it("declares nothing when the host refuses, naming the real cause", async () => {
    const tool = createCreateDocTool(deps({ createDoc: async () => ({ status: "refused", code: "e2e_host" }) }))
    const input = { reason: "started the plan" }
    const result = await tool.config.execute(input, EXEC_OPTS)
    expect({ output: result.output, effects: tool.config.trace.effects?.(input, result) }).toEqual({
      output: "Refused (e2e_host): encrypted streams cannot host docs. Nothing was written.",
      effects: [],
    })
  })
})
