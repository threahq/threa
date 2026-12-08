import { describe, it, expect } from "bun:test"
import type { EvalContext, Evaluator } from "../../framework/types"
import {
  diffSections,
  writeDecisionEvaluator,
  singleWriteEvaluator,
  scopedChangeEvaluator,
  reasonPresentEvaluator,
} from "./evaluators"
import type { DocEditOutput, DocEditExpected } from "./types"

const ctx = {} as EvalContext

const WRITE: DocEditExpected = {
  shouldWrite: true,
  touchedSectionMustMatch: /\[x\].*AWS access key/i,
  maxTouchedSections: 1,
  replaceableLine: /AWS access key/i,
}

const TASKS_BEFORE = "- [ ] Revoke the old AWS access key\n- [ ] Rotate the Stripe secret"

const tickedTask = {
  blockId: "block_tasks",
  before: TASKS_BEFORE,
  after: "- [x] Revoke the old AWS access key\n- [ ] Rotate the Stripe secret",
}

function output(over: Partial<DocEditOutput>): DocEditOutput {
  return {
    input: { message: "hi" },
    wrote: false,
    writeCount: 0,
    personaUpdateCount: 0,
    decoyPersonaUpdateCount: 0,
    decoyTouchedSections: [],
    createdDocCount: 0,
    titleChanged: false,
    touchedSections: [],
    removedBlockIds: [],
    reasons: [],
    ...over,
  }
}

const written = (over: Partial<DocEditOutput> = {}) =>
  output({
    wrote: true,
    writeCount: 1,
    personaUpdateCount: 1,
    touchedSections: [tickedTask],
    reasons: ["AWS key live"],
    ...over,
  })

async function passed(
  evaluator: Evaluator<DocEditOutput, DocEditExpected>,
  out: DocEditOutput,
  expected: DocEditExpected
): Promise<boolean> {
  return (await evaluator.evaluate(out, expected, ctx)).passed
}

describe("diffSections", () => {
  it("should report changed and added sections and removed ids when the doc moved", () => {
    const baseline = new Map([
      ["block_title", "# Rotation tracker"],
      ["block_tasks", "- [ ] Revoke"],
      ["block_gone", "stale"],
    ])
    const after = new Map([
      ["block_title", "# Rotation tracker"],
      ["block_tasks", "- [x] Revoke"],
      ["block_new", "| GitHub token |"],
    ])
    expect(diffSections(baseline, after)).toEqual({
      touchedSections: [
        { blockId: "block_tasks", before: "- [ ] Revoke", after: "- [x] Revoke" },
        { blockId: "block_new", before: null, after: "| GitHub token |" },
      ],
      removedBlockIds: ["block_gone"],
    })
  })
})

describe("writeDecisionEvaluator", () => {
  it("should pass only when the write matches the expectation and the task did not error", async () => {
    expect({
      expectedAndWrote: await passed(writeDecisionEvaluator, written(), WRITE),
      expectedNoWrite: await passed(writeDecisionEvaluator, output({}), WRITE),
      chitchatWrote: await passed(writeDecisionEvaluator, written(), { shouldWrite: false }),
      chitchatClean: await passed(writeDecisionEvaluator, output({}), { shouldWrite: false }),
      sessionFailed: await passed(writeDecisionEvaluator, output({ error: "agent session failed: boom" }), {
        shouldWrite: false,
      }),
    }).toEqual({
      expectedAndWrote: true,
      expectedNoWrite: false,
      chitchatWrote: false,
      chitchatClean: true,
      sessionFailed: false,
    })
  })
})

describe("singleWriteEvaluator", () => {
  it("should require exactly one write on write cases and ignore the rest", async () => {
    expect({
      one: await passed(singleWriteEvaluator, written(), WRITE),
      none: await passed(singleWriteEvaluator, written({ writeCount: 0, personaUpdateCount: 0 }), WRITE),
      loop: await passed(singleWriteEvaluator, written({ writeCount: 3, personaUpdateCount: 3 }), WRITE),
      chitchat: await passed(singleWriteEvaluator, written({ writeCount: 2 }), { shouldWrite: false }),
    }).toEqual({ one: true, none: false, loop: false, chitchat: true })
  })
})

describe("scopedChangeEvaluator", () => {
  it("should fail when more sections moved than allowed", async () => {
    const r = await scopedChangeEvaluator.evaluate(
      written({ touchedSections: [tickedTask, { blockId: "block_new", before: null, after: "stray paragraph" }] }),
      WRITE,
      ctx
    )
    expect(r).toMatchObject({ passed: false, details: "2 sections changed or added (max 1)" })
  })

  it("should fail when a block was removed", async () => {
    const r = await scopedChangeEvaluator.evaluate(written({ removedBlockIds: ["block_table"] }), WRITE, ctx)
    expect(r).toMatchObject({ passed: false, details: "removed blocks block_table" })
  })

  it("should fail naming the dropped line when a non-replaceable line disappears", async () => {
    const r = await scopedChangeEvaluator.evaluate(
      written({ touchedSections: [{ ...tickedTask, after: "- [x] Revoke the old AWS access key" }] }),
      WRITE,
      ctx
    )
    expect(r).toMatchObject({ passed: false, details: 'dropped line "- [ ] Rotate the Stripe secret" in block_tasks' })
  })

  it("should fail when the decoy doc was written on a case that expects it untouched", async () => {
    const expected: DocEditExpected = { ...WRITE, decoy: "untouched" }
    expect({
      untouched: await scopedChangeEvaluator.evaluate(written(), expected, ctx),
      written: await scopedChangeEvaluator.evaluate(written({ decoyPersonaUpdateCount: 1 }), expected, ctx),
    }).toEqual({
      untouched: { name: "scoped-change", score: 1, passed: true, details: undefined },
      written: {
        name: "scoped-change",
        score: 0,
        passed: false,
        details: "decoy doc got 1 updates (expected none)",
      },
    })
  })
})

describe("reasonPresentEvaluator", () => {
  it("should require a non-blank reason on every persona edit when the case expects a write", async () => {
    expect({
      present: await passed(reasonPresentEvaluator, written(), WRITE),
      blank: await passed(reasonPresentEvaluator, written({ reasons: ["ok", "  "] }), WRITE),
      missingEvent: await passed(reasonPresentEvaluator, written({ personaUpdateCount: 2, reasons: ["ok"] }), WRITE),
      missingDecoyEvent: await passed(
        reasonPresentEvaluator,
        written({ personaUpdateCount: 1, decoyPersonaUpdateCount: 1, reasons: ["ok"] }),
        WRITE
      ),
      chitchat: await passed(reasonPresentEvaluator, written({ reasons: [""] }), { shouldWrite: false }),
    }).toEqual({ present: true, blank: false, missingEvent: false, missingDecoyEvent: false, chitchat: true })
  })
})
