import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

const checkout = "export const hold = async (pool: { connect(): Promise<unknown> }) => pool.connect()"

export default {
  "apps/control-plane/src/features/fixture/lock.ts": {
    source: checkout,
    rule: "threa/transaction-owner",
  },
  "apps/control-plane/src/features/workos-authz/org-admin-lock.ts": {
    source: checkout,
  },
  "apps/control-plane/src/features/fixture/lock.test.ts": {
    source: checkout,
  },
} satisfies Record<string, OxlintFixtureCase>
