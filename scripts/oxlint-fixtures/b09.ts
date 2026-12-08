import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/control-plane/src/features/fixture/handlers.ts": {
    source: "export const read = (req: { query: { state?: string } }) => req.query.state",
    rule: "threa/request-input-through-schema",
  },
  "apps/control-plane/src/features/fixture/validated-handlers.ts": {
    source:
      "import { validateRequest } from '@threahq/backend-common'\nexport const read = (schema: unknown, req: { query: unknown }) => validateRequest(schema as never, req.query)",
  },
  "apps/control-plane/src/features/fixture/service.ts": {
    source: "export const read = (req: { query: { state?: string } }) => req.query.state",
  },
  "apps/control-plane/src/features/fixture/error-body.ts": {
    source: "export const fail = (res: any) => res.status(404).json({ error: 'Not found' })",
    rule: "threa/no-error-status-response",
  },
  "apps/control-plane/src/features/fixture/error-body.test.ts": {
    source: "export const fail = (res: any) => res.status(404).json({ error: 'Not found' })",
  },
  "apps/control-plane/src/features/integrations/handlers.ts": {
    source: "export const fail = (res: any) => res.status(404).json({ error: 'Workspace not found' })",
  },
} satisfies Record<string, OxlintFixtureCase>
