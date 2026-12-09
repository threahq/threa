import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "import * as panel from './panel'\nvi.spyOn(panel, 'DescriptionSection').mockImplementation(() => null)",
    flagged: true,
    why: "vi.spyOn on a namespace import's component",
  },
  {
    code: "import { spyOn } from 'bun:test'\nimport * as panel from './panel'\nspyOn(panel, 'BoardFeedList')",
    flagged: true,
    why: "a bare spyOn",
  },
  {
    code: "import { vi as v } from 'vitest'\nimport * as panel from './panel'\nv.spyOn(panel, `MembersTab`)",
    flagged: true,
    why: "an aliased vi and a template key",
  },
  {
    code: "test('x', async () => {\n  const panel = await import('./panel')\n  vi.spyOn(panel, 'GeneralTab')\n})",
    flagged: true,
    why: "a dynamically imported module",
  },
  {
    code: "import * as hooks from './hooks'\nvi.spyOn(hooks, 'useStreamSettings')",
    flagged: false,
    why: "a hook spy",
  },
  { code: "import * as api from './api'\nvi.spyOn(api, 'get')", flagged: false, why: "an API seam" },
  {
    code: "import { CursorLock } from './cursor-lock'\nvi.spyOn(CursorLock.prototype, 'run')\nvi.spyOn(CursorLock, 'Create')",
    flagged: false,
    why: "a class, not a namespace import",
  },
  {
    code: "const panel = { Widget: () => null }\nvi.spyOn(panel, 'Widget')",
    flagged: false,
    why: "a local object",
  },
  {
    code: "import * as panel from './panel'\nvi.spyOn(panel, name)",
    flagged: false,
    why: "a dynamic key",
  },
  {
    code: "import * as constants from './constants'\nvi.spyOn(constants, 'MAX_ROWS', 'get')",
    flagged: false,
    why: "a SCREAMING_CASE constant",
  },
]

test("flags stubbing a component in a frontend test", () => {
  const { actual, expected } = lintCases("no-component-stub", CASES, { filename: "case.test.tsx" })

  expect(actual).toEqual(expected)
})
