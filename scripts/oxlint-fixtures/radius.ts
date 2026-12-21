import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/default-radius.tsx": {
    source: 'export const Card = () => <div className="rounded-lg border" />',
    rule: "eslint-compat/no-restricted-syntax",
  },
  "apps/frontend/src/components/scale-radius.tsx": {
    source: 'export const Card = () => <div className="rounded-surface border" />',
  },
} satisfies Record<string, OxlintFixtureCase>
