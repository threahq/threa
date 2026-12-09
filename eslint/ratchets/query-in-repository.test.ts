import { describe, expect, test } from "bun:test"
import { queryInRepositoryAllowlist, queryOwners } from "../threa-plugin.js"
import { countViolations, ratchetOffences } from "../lib/ratchet"

const SERVER_GLOBS = [
  "apps/backend/src/**/*.ts",
  "apps/control-plane/src/**/*.ts",
  "apps/memory/src/**/*.ts",
  "apps/bridge/src/**/*.ts",
  "packages/backend-common/src/**/*.ts",
  "packages/memory/src/**/*.ts",
  "packages/record/src/**/*.ts",
]

describe("only repositories and the SQL infrastructure execute statements", () => {
  test("no file runs more statements outside a repository than its recorded ratchet", async () => {
    const found = await countViolations({
      engine: "eslint",
      rule: "threa/query-in-repository",
      globs: SERVER_GLOBS,
      ignores: ["**/*.test.ts"],
      ruleOptions: [{ owners: queryOwners }],
      allowInlineConfig: false,
    })
    const offences = ratchetOffences(found, queryInRepositoryAllowlist)

    expect(
      offences,
      `SQL outside repositories moved off its recorded baseline.\n\n` +
        `Went UP, or a file appeared: move the statement into a *-repository.ts method and call it ` +
        `(INV-5). A FOR UPDATE read becomes a lockForUpdate method. A module that must run SQL on a ` +
        `connection it holds goes in queryOwners with its reason. eslint-disable does not count here.\n\n` +
        `Went DOWN: lower the number in queryInRepositoryAllowlist ` +
        `(eslint/allowlists/query-in-repository.js), or delete the entry.\n\n${offences.join("\n")}`
    ).toEqual([])
  }, 120_000)
})
