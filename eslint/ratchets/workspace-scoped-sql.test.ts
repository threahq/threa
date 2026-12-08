import { describe, test, expect } from "bun:test"
import { unscopedSqlAllowlist } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

const RULE = "threa/workspace-scoped-sql"
const IGNORES = ["**/*.test.ts", "**/migrations/**"]

describe("every SQL statement constrains workspace_id on the workspace-scoped tables it touches", () => {
  test("no file holds more unscoped table references than its recorded ratchet", async () => {
    const workspaceScoped = await countViolations({
      engine: "eslint",
      rule: RULE,
      ignores: IGNORES,
      allowInlineConfig: false,
      globs: [
        "apps/backend/src/**/*.ts",
        "packages/backend-common/src/**/*.ts",
        "packages/record/src/**/*.ts",
        "packages/memory/src/**/*.ts",
        "apps/memory/src/**/*.ts",
      ],
    })
    const tenantScoped = await countViolations({
      engine: "eslint",
      rule: RULE,
      ignores: IGNORES,
      allowInlineConfig: false,
      allowInlineConfig: false,
      globs: ["apps/bridge/src/**/*.ts"],
      ruleOptions: [{ column: "tenant_id" }],
    })
    const offences = ratchetOffences({ ...workspaceScoped, ...tenantScoped }, unscopedSqlAllowlist)

    expect(
      offences,
      `Unscoped SQL references moved off their recorded baseline.\n\n` +
        `Went UP, or a file appeared: a copy of the row can exist in another ` +
        `workspace under the same id (INV-8). Scope the statement — constrain ` +
        `<alias>.workspace_id, or name workspace_id in the INSERT column list. ` +
        `If a table is cross-workspace by design (queue claims, sweepers, lookups by a ` +
        `global secret such as a key hash), name its alias inside the statement's SQL: ` +
        `\`-- threa:cross-workspace <alias>[, <alias>] -- <reason>\`. ` +
        `This count ignores eslint-disable comments, so a disable is a violation here.\n\n` +
        `Went DOWN: thank you — lower the number in unscopedSqlAllowlist ` +
        `(eslint/allowlists/workspace-scoped-sql.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
