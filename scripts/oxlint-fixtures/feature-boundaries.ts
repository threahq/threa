import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/control-plane/src/features/accounts/deep.ts": {
    source: "import { WorkspaceRepository } from '../workspaces/repository'\nexport { WorkspaceRepository }",
    rule: "threa/feature-boundaries",
  },
  "apps/control-plane/src/features/accounts/deep-type.ts": {
    source: "export type Repo = import('../workspaces/repository').WorkspaceRepository",
    rule: "threa/feature-boundaries",
  },
  "apps/control-plane/src/features/accounts/barrel.ts": {
    source: "import { WorkspaceRepository } from '../workspaces'\nexport { WorkspaceRepository }",
  },
  "apps/control-plane/src/lib/reaches-feature.ts": {
    source: "export const load = () => import('../features/workspaces')",
    rule: "threa/feature-boundaries",
  },
  "apps/control-plane/tests/feature-internals.ts": {
    source:
      "import { WorkspaceRepository } from '../src/features/workspaces/repository'\nexport { WorkspaceRepository }",
  },
} satisfies Record<string, OxlintFixtureCase>
