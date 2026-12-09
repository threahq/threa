import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "packages/backend-common/src/b03-fixture/deprecated.ts": {
    source: "export interface Config {\n  /** @deprecated Prefer `tiers`. */\n  maxActiveTokens?: number\n}\n",
    rule: "threa/no-deprecated-tag",
  },
  "apps/frontend/src/b03-fixture/deprecated.tsx": {
    source: "/** @deprecated Use RichInput instead */\nexport const SearchEditor = () => null\n",
    rule: "threa/no-deprecated-tag",
  },
  "apps/frontend/src/b03-fixture/renamed.tsx": {
    source: "export const RichInput = () => null\n",
  },
} satisfies Record<string, OxlintFixtureCase>
