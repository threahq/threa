import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/bootstrap-reader.tsx": {
    source:
      "export const streamsOf = (qc, ws) => qc.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(ws))?.streams",
    rule: "threa/bootstrap-cache-read",
  },
  "apps/frontend/src/hooks/use-workspaces.ts": {
    source: "export const readBootstrap = (qc, ws) => qc.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(ws))",
  },
  "apps/frontend/src/hooks/use-bootstrap-reader.test.ts": {
    source: "export const streamsOf = (qc, ws) => qc.getQueryData(workspaceKeys.bootstrap(ws))?.streams",
  },
} satisfies Record<string, OxlintFixtureCase>
