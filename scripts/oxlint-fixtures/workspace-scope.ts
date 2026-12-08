import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/memory/src/sweep-marked.ts": {
    source:
      "export const sweep = sql`\n  -- threa:cross-workspace memo_pending_items -- the sweep covers every workspace\n  DELETE FROM memo_pending_items WHERE processed_at < $1`",
  },
  "apps/memory/src/sweep-unmarked.ts": {
    source: "export const sweep = sql`DELETE FROM memo_pending_items WHERE processed_at < $1`",
    rule: "threa/workspace-scoped-sql",
  },
  "apps/memory/src/marker-typo.ts": {
    source:
      "export const find = sql`\n  -- threa:cross-workspace x -- typo\n  SELECT id FROM memos m WHERE m.workspace_id = $1`",
    rule: "threa/workspace-scoped-sql",
  },
  "apps/memory/src/string-statement.ts": {
    source: 'export const find = "SELECT id FROM memos WHERE id = $1"',
    rule: "threa/workspace-scoped-sql",
  },
  "apps/bridge/src/tenant-sweep-marked.ts": {
    source:
      "export const sweep = sql`\n  -- threa:cross-workspace slack_events -- retention covers every tenant\n  DELETE FROM slack_events WHERE received_at < $1`",
  },
} satisfies Record<string, OxlintFixtureCase>
