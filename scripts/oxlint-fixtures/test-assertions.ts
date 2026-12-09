import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

const FIELD_RUN =
  "import { expect } from '@playwright/test'\nconst row = { a: 1, b: 2, c: 3 }\nexpect(row.a).toBe(1)\nexpect(row.b).toBe(2)\nexpect(row.c).toBe(3)\n"
const COMPONENT_STUB = "import * as panel from './panel'\nvi.spyOn(panel, 'DescriptionSection')\n"

export default {
  "apps/backend/src/features/drafts/field-run.test.ts": {
    source: FIELD_RUN,
    rule: "threa/prefer-one-object-assertion",
  },
  "apps/frontend/src/hooks/field-run.test.ts": { source: FIELD_RUN, rule: "threa/prefer-one-object-assertion" },
  "tests/browser/field-run.spec.ts": { source: FIELD_RUN, rule: "threa/prefer-one-object-assertion" },
  "apps/backend/src/features/drafts/field-run.ts": { source: FIELD_RUN },
  "apps/frontend/src/components/new-panel.test.tsx": { source: COMPONENT_STUB, rule: "threa/no-component-stub" },
  "apps/backoffice/src/pages/new-page.test.tsx": { source: COMPONENT_STUB, rule: "threa/no-component-stub" },
  "apps/frontend/src/pages/board.test.tsx": { source: COMPONENT_STUB },
  "packages/backend-common/src/outbox/stub.test.ts": { source: COMPONENT_STUB },
} satisfies Record<string, OxlintFixtureCase>
