import type { ESLint, Linter } from "eslint"

declare const threaPlugin: ESLint.Plugin
export default threaPlugin

export declare const dotenvRestrictedImportPattern: { group: string[]; message: string }
export declare const providerSdkRestrictedImportPattern: { group: string[]; message: string }
export declare const testRestrictedProperties: Array<{ object: string; property: string; message: string }>
export declare const viMockRestrictedSyntax: { selector: string; message: string }

/** Repo-relative test file -> count of SQL-text assertions predating INV-68. */
export declare const sqlTextAssertionAllowlist: Record<string, number>
/** The allowlist's paths, rebased onto a package that lints from its own root. */
export declare function sqlTextAssertionExemptions(packageDir: string): string[]

/** Table name -> the reason it has no workspace_id column. */
export declare const workspaceIdExemptTables: Record<string, string>
/** Repo-relative source file -> count of SQL table references that predate `threa/workspace-scoped-sql`. */
export declare const unscopedSqlAllowlist: Record<string, number>
/** The allowlist's paths, rebased onto a package that lints from its own root. */
export declare function unscopedSqlExemptions(packageDir: string): string[]

export declare function exemptionBlock(
  paths: string[],
  ruleNames: string[]
): { files: string[]; rules: Record<string, "off"> }

/** Flat config for a backend package linting from its own root. */
export declare function backendPackageLintConfig(opts: {
  packageDir: string
  parser: unknown
  tsPlugin: unknown
  scopeColumn?: string
}): Linter.Config[]
