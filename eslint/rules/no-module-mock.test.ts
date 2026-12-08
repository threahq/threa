import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  { code: "import { mock } from 'bun:test'\nmock.module('x', () => ({}))", flagged: true, why: "bun mock.module" },
  { code: "import { mock as m } from 'bun:test'\nm.module('x', () => ({}))", flagged: true, why: "an alias of mock" },
  {
    code: "import * as bun from 'bun:test'\nbun.mock.module('x', () => ({}))",
    flagged: true,
    why: "a namespace import",
  },
  { code: "import { mock } from 'bun:test'\nmock['module']('x', () => ({}))", flagged: true, why: "a computed member" },
  { code: "import { vi as v } from 'bun:test'\nv.mock('x')", flagged: true, why: "an alias of bun's vi" },
  {
    code: "import * as bun from 'bun:test'\nbun.jest.mock('x')",
    flagged: true,
    why: "bun's jest through a namespace import",
  },
  { code: "vi.mock('x')", flagged: true, why: "global vi.mock" },
  { code: "import { vi as v } from 'vitest'\nv.doMock('x')", flagged: true, why: "an alias of vi" },
  { code: "vi.unmock('x')", flagged: true, why: "vi.unmock" },
  { code: "jest.mock('x')", flagged: true, why: "jest.mock" },
  { code: "const replace = vi.mock\nreplace('x')", flagged: true, why: "an alias of vi.mock" },
  { code: "import { mock } from 'bun:test'\nconst fn = mock(() => 1)", flagged: false, why: "a mock function" },
  { code: "import { spyOn } from 'bun:test'\nspyOn(api, 'get')", flagged: false, why: "a scoped spy" },
  { code: "vi.fn(); vi.spyOn(api, 'get'); vi.stubGlobal('fetch', f)", flagged: false, why: "vi helpers" },
  { code: "const mock = { module: () => 1 }\nmock.module()", flagged: false, why: "a local object named mock" },
  { code: "expect(fn.mock.calls).toEqual([])", flagged: false, why: "a mock's call record" },
]

test("flags process-wide module replacement", () => {
  const { actual, expected } = lintCases("no-module-mock", CASES, { filename: "case.test.ts" })

  expect(actual).toEqual(expected)
})
