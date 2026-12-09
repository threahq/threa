import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: 'import { StreamRepository } from "./repository"\nexport const get = (pool, id) => StreamRepository.findById(pool, id)',
    flagged: true,
    why: "a handler reading through a repository",
  },
  {
    code: 'import { UserRepository as Users } from "../workspaces"\nexport const get = (pool, id) => Users.findById(pool, id)',
    flagged: true,
    why: "a repository imported under an alias",
  },
  {
    code: "export const get = (deps, id) => deps.StreamRepository.findById(deps.pool, id)",
    flagged: true,
    why: "a repository reached through a member",
  },
  {
    code: 'import { withTransaction } from "../../db"\nexport const run = (pool) => withTransaction(pool, (client) => client)',
    flagged: true,
    why: "a handler opening a transaction",
  },
  {
    code: 'import { withClient as hold } from "../../db"\nexport const run = (pool) => hold(pool, (client) => client)',
    flagged: true,
    why: "a connection opener imported under an alias",
  },
  {
    code: 'export const run = (pool) => pool.query("SELECT 1")',
    flagged: true,
    why: "a handler running SQL",
  },
  {
    code: "export const get = (streamService, id) => streamService.getStreamById(id)",
    flagged: false,
    why: "a handler calling a service",
  },
  {
    code: "export const withTransaction = (fn) => fn()\nexport const run = () => withTransaction(() => 1)",
    flagged: false,
    why: "a local function that shares the opener's name is not the db helper",
  },
  {
    code: 'import { StreamRepository } from "./repository"\nexport const get = (pool, id) => StreamRepository.findById(pool, id)',
    filename: "apps/backend/src/features/streams/service.ts",
    flagged: false,
    why: "a service owns repository calls",
  },
  {
    code: 'import { StreamRepository } from "./repository"\nexport function createStreamRoutes() { return { get: (pool, id) => StreamRepository.findById(pool, id) } }',
    filename: "apps/backend/src/features/streams/router.ts",
    flagged: false,
    why: "a module that neither is named handlers.ts nor exports a handler factory",
  },
  {
    code: 'import { StreamRepository } from "./repository"\nexport function createStreamWebhookHandlers(pool) { return { get: (id) => StreamRepository.findById(pool, id) } }',
    filename: "apps/backend/src/features/streams/webhooks.ts",
    flagged: true,
    why: "a module exporting a create*Handlers factory, whatever its name",
  },
  {
    code: 'import { StreamRepository } from "./repository"\nfunction createStreamWebhookHandlers(pool) { return { get: (id) => StreamRepository.findById(pool, id) } }\nexport { createStreamWebhookHandlers }',
    filename: "apps/backend/src/features/streams/webhooks.ts",
    flagged: true,
    why: "a handler factory exported through a specifier",
  },
  {
    code: 'import { StreamRepository } from "./repository"\nexport const get = (pool, id) => StreamRepository.findById(pool, id)',
    filename: "apps/backend/src/features/streams/tier-sync-handlers.ts",
    flagged: true,
    why: "a hyphenated *-handlers.ts file",
  },
]

test("flags repository, transaction and SQL calls in handler modules", () => {
  const { actual, expected } = lintCases("thin-handlers", CASES, {
    filename: "apps/backend/src/features/streams/handlers.ts",
  })

  expect(actual).toEqual(expected)
})
