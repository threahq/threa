import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

const repositoryCall =
  'import { IntegrationRouteRepository } from "./repository"\nexport const list = (pool: unknown) => IntegrationRouteRepository.list(pool)'
const statement = 'export const read = (db: { query(text: string): Promise<unknown> }) => db.query("SELECT 1")'
const rowCallInLoop =
  'import { OutboxRepository } from "../../lib/outbox"\nexport async function emit(db: unknown, events: unknown[]) { for (const event of events) await OutboxRepository.insert(db, event) }'

export default {
  "apps/control-plane/src/features/b08-fixture/handlers.ts": {
    source: repositoryCall,
    rule: "threa/thin-handlers",
  },
  "apps/control-plane/src/features/integration-routes/handlers.ts": {
    source: repositoryCall,
  },
  "apps/control-plane/src/features/b08-fixture/handlers.test.ts": {
    source: repositoryCall,
  },
  "apps/control-plane/src/features/b08-fixture/service.ts": {
    source: statement,
    rule: "threa/query-in-repository",
  },
  "apps/control-plane/src/features/b08-fixture/repository.ts": {
    source: statement,
  },
  "apps/control-plane/src/lib/workos-event-poller-lock.ts": {
    source: statement,
  },
  "apps/control-plane/src/features/b08-fixture/emit.ts": {
    source: rowCallInLoop,
    rule: "threa/no-row-call-in-loop-with-batch-sibling",
  },
  "apps/control-plane/src/features/b08-fixture/emit.test.ts": {
    source: rowCallInLoop,
  },
} satisfies Record<string, OxlintFixtureCase>
