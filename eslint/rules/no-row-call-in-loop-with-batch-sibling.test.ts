import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const MAP = [{ batchMethods: { StreamRepository: { findById: "findByIds" } } }]
const IMPORT = 'import { StreamRepository } from "./repository"\n'

const CASES: LintCase[] = [
  {
    code: `${IMPORT}for (const id of ids) { await StreamRepository.findById(db, id) }`,
    flagged: true,
    why: "a for-of awaiting the row method",
  },
  {
    code: `${IMPORT}for (let i = 0; i < ids.length; i++) { const s = await StreamRepository.findById(db, ids[i]) }`,
    flagged: true,
    why: "an indexed for loop",
  },
  {
    code: 'import { StreamRepository as Streams } from "./repository"\nfor (const id of ids) { await Streams.findById(db, id) }',
    flagged: true,
    why: "the repository under an import alias",
  },
  {
    code: `${IMPORT}for (const id of ids) { try { await StreamRepository.findById(db, id) } catch { continue } }`,
    flagged: true,
    why: "a for-of that skips failures is still a set",
  },
  {
    code: `${IMPORT}const streams = await StreamRepository.findByIds(db, ids)`,
    flagged: false,
    why: "the batch sibling",
  },
  {
    code: `${IMPORT}const stream = await StreamRepository.findById(db, id)`,
    flagged: false,
    why: "a single read outside a loop",
  },
  {
    code: `${IMPORT}for (const id of ids) { await StreamRepository.update(db, id) }`,
    flagged: false,
    why: "a method with no batch sibling",
  },
  {
    code: `${IMPORT}for (const id of ids) { jobs.push(async () => { await StreamRepository.findById(db, id) }) }`,
    flagged: false,
    why: "a function boundary between the loop and the call",
  },
  {
    code: `${IMPORT}let id = start\nwhile (id) { const s = await StreamRepository.findById(db, id); id = s.parentId }`,
    flagged: false,
    why: "a chain walk, where each read needs the previous result",
  },
  {
    code: `${IMPORT}for (let attempt = 0; attempt < 3; attempt++) { const s = await StreamRepository.findById(db, id); if (s) break }`,
    flagged: false,
    why: "a retry loop by its counter",
  },
  {
    code: `${IMPORT}while (true) { try { return await StreamRepository.findById(db, id) } catch { continue } }`,
    flagged: false,
    why: "a retry loop by catch-and-continue",
  },
  {
    code: `${IMPORT}for (const id of ids) {\n  // eslint-disable-next-line threa/no-row-call-in-loop-with-batch-sibling -- each read depends on the last write\n  await StreamRepository.findById(db, id)\n}`,
    flagged: false,
    why: "the reasoned disable escape",
  },
]

test("flags a row method awaited in a loop when the repository has a batch sibling", () => {
  const { actual, expected } = lintCases("no-row-call-in-loop-with-batch-sibling", CASES, {
    filename: "apps/backend/src/features/streams/service.ts",
    options: MAP,
  })

  expect(actual).toEqual(expected)
})

test("the default map is the generated one", () => {
  const { actual, expected } = lintCases("no-row-call-in-loop-with-batch-sibling", [
    {
      code: 'import { OutboxRepository } from "../../lib/outbox"\nfor (const e of events) { await OutboxRepository.insert(db, e) }',
      flagged: true,
      why: "OutboxRepository.insert has insertMany in the generated map",
    },
  ])

  expect(actual).toEqual(expected)
})
