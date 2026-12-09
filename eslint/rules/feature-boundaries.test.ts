import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const FEATURE = "apps/backend/src/features/streams/service.ts"
const LIB = "apps/backend/src/lib/outbox/handler.ts"
const EXEMPT_LIB = "apps/backend/src/lib/outbox/audiences.ts"
const exemptions = [{ exemptions: { "lib/outbox/audiences.ts": "routes sockets by guest visibility" } }]

const CASES: LintCase[] = [
  { code: "import { A } from '../attachments/excel/extractor'", flagged: true, why: "a deep static import" },
  { code: "export { A } from '../attachments/excel'", flagged: true, why: "a deep named re-export" },
  { code: "export * from '../attachments/excel'", flagged: true, why: "a deep star re-export" },
  { code: "await import('../attachments/excel/extractor')", flagged: true, why: "a deep dynamic import" },
  { code: "await import(`../attachments/excel/extractor`)", flagged: true, why: "a deep dynamic template import" },
  { code: "let s: import('../calls/service').CallService", flagged: true, why: "a deep import type" },
  { code: "import type { A } from '../public-api/versions'", flagged: true, why: "a deep type-only import" },
  { code: "mock.module('../attachments/repository', () => ({}))", flagged: true, why: "a deep mock.module" },
  {
    code: "import { A } from '../../features/attachments/excel'",
    flagged: true,
    why: "a deep import spelled through features/",
  },
  {
    code: "import { A } from './features/bot-runtimes/invocation-outbox-handler'",
    flagged: true,
    why: "a deep import from outside features/",
    filename: "apps/backend/src/server.ts",
  },
  {
    code: "import { A } from '../features/public-api/routes'",
    flagged: true,
    why: "a deep import from middleware/",
    filename: "apps/backend/src/middleware/api-version.ts",
  },
  { code: "import { A } from '../../features/workspaces'", flagged: true, why: "lib reaching a barrel", filename: LIB },
  {
    code: "await import('../../features/workspaces')",
    flagged: true,
    why: "lib reaching features through import()",
    filename: LIB,
  },
  { code: "import type { A } from '../../features/streams'", flagged: true, why: "lib reaching a type", filename: LIB },
  {
    code: "import { A } from '../../features/workspaces'",
    flagged: false,
    why: "an exempt lib file reaching a barrel",
    filename: EXEMPT_LIB,
    options: exemptions,
  },
  {
    code: "import { A } from '../../features/messaging/sharing'",
    flagged: true,
    why: "an exempt lib file still goes through the barrel",
    filename: EXEMPT_LIB,
    options: exemptions,
  },
  {
    code: "import { A } from '../../features/workspaces'",
    flagged: true,
    why: "an exemption names one file, not its siblings",
    filename: LIB,
    options: exemptions,
  },
  {
    code: "import { A } from '../features/x'",
    flagged: true,
    why: "a control-plane lib file",
    filename: "apps/control-plane/src/lib/x.ts",
  },
  { code: "import { A } from '../attachments'", flagged: false, why: "a barrel" },
  { code: "import { A } from '../attachments/index'", flagged: false, why: "an explicit barrel index" },
  { code: "await import('../attachments')", flagged: false, why: "a dynamic barrel import" },
  { code: "let s: import('../calls').CallService", flagged: false, why: "a barrel import type" },
  { code: "import { A } from './repository'", flagged: false, why: "a sibling inside the same feature" },
  {
    code: "import { A } from '../streams/access/helpers'",
    flagged: false,
    why: "its own feature spelled from outside",
  },
  { code: "import { A } from '../../lib/outbox/repository'", flagged: false, why: "a lib module" },
  { code: "import { z } from 'zod'", flagged: false, why: "a package" },
  { code: "await import(name)", flagged: false, why: "a computed specifier" },
  {
    code: "const mock = { module: (x: string) => x }\nmock.other('../a/b')",
    flagged: false,
    why: "another member call",
  },
  {
    code: "import { A } from '../features/x/internal'",
    flagged: false,
    why: "a file with no src/ root",
    filename: "apps/backend/tests/integration/x.test.ts",
  },
  {
    code: "import { A } from '../lib/queue'",
    flagged: false,
    why: "lib reaching lib",
    filename: LIB,
  },
]

test("features reach other features through barrels, lib never reaches features", () => {
  const { actual, expected } = lintCases("feature-boundaries", CASES, { filename: FEATURE })

  expect(actual).toEqual(expected)
})
