import type { ESLint, Linter } from "eslint"

declare const threaPlugin: ESLint.Plugin
export default threaPlugin

export declare const dotenvRestrictedImportPattern: { group: string[]; message: string }
export declare const aiProviderImportRestriction: {
  patterns: Array<{ group: string[]; message: string }>
  paths: Array<{ name: string; importNames: string[]; message: string }>
}
export declare const primitiveRestrictedImportPattern: { regex: string; message: string }
export declare const lucideRestrictedImportPattern: { regex: string; message: string }
export declare const floatingUiRestrictedImportPattern: { regex: string; message: string }

export declare const componentApiCallAllowlist: Record<string, number>
export declare function componentApiCallExemptions(packageDir: string): string[]

/** Repo-relative test file -> count of SQL-text assertions predating INV-68. */
export declare const sqlTextAssertionAllowlist: Record<string, number>
/** The allowlist's paths, rebased onto a package that lints from its own root. */
export declare function sqlTextAssertionExemptions(packageDir: string): string[]

export declare const componentStubAllowlist: Record<string, number>

/** Table name -> the reason it has no workspace_id column. */
export declare const workspaceIdExemptTables: Record<string, string>
export declare const workspaceIdNullableTables: {
  threa: Record<string, string>
  memoryService: Record<string, string>
}
/** Repo-relative source file -> count of SQL table references that predate `threa/workspace-scoped-sql`. */
export declare const unscopedSqlAllowlist: Record<string, number>
/** The allowlist's paths, rebased onto a package that lints from its own root. */
export declare function unscopedSqlExemptions(packageDir: string): string[]

export declare const errorStatusResponseAllowlist: Record<string, number>
export declare function errorStatusResponseExemptions(packageDir: string): string[]
export declare const HTTP_HANDLER_FILES: string[]
export declare const scrollPositioningEffectAllowlist: Record<string, number>
export declare function scrollPositioningEffectExemptions(packageDir: string): string[]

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

export declare const transactionConnectHolders: Record<string, string>
export declare const TRANSACTION_OWNER_RULE: Linter.RuleEntry
export declare function transactionOwnerExemptions(packageDir: string): string[]
export declare const timestampPredicateAllowlist: Record<string, number>
export declare function timestampPredicateExemptions(packageDir: string): string[]
export declare function streamMembershipOwnerExemptions(packageDir: string): string[]
export declare const thinHandlerAllowlist: Record<string, number>
export declare function thinHandlerExemptions(packageDir: string): string[]
export declare const queryOwners: Record<string, string>
export declare const queryInRepositoryAllowlist: Record<string, number>
export declare const QUERY_IN_REPOSITORY_RULE: Linter.RuleEntry
export declare function queryInRepositoryExemptions(packageDir: string): string[]
export declare const rowCallInLoopAllowlist: Record<string, number>
export declare function rowCallInLoopExemptions(packageDir: string): string[]

export declare function envAccessBlocks(packageDir: string): Array<{ files: string[]; rules: Linter.RulesRecord }>
export declare const bootstrapCacheOwners: string[]
export declare const bootstrapCacheReadAllowlist: Record<string, number>
export declare function bootstrapCacheOwnerPaths(packageDir: string): string[]
