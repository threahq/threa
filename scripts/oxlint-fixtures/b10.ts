import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/backend/src/features/b10/row-mapper.ts": {
    source: 'export const status = (row) => row.status as "active" | "disabled" | "archived"',
    rule: "threa/no-literal-union-cast",
  },
  "apps/frontend/src/hooks/use-b10-zone.ts": {
    source: 'export const zone = (el) => el.dataset.zone as ("main" | "panel")[]',
    rule: "threa/no-literal-union-cast",
  },
  "packages/prosemirror/src/b10-guard.ts": {
    source: "export const status = (row) => personaStatusSchema.parse(row.status)",
  },
} satisfies Record<string, OxlintFixtureCase>
