import { componentApiCallAllowlist } from "./allowlists/no-component-api-calls.js"
import { errorStatusResponseAllowlist } from "./allowlists/no-error-status-response.js"
import { scrollPositioningEffectAllowlist } from "./allowlists/no-scroll-positioning-effect.js"
import { sqlTextAssertionAllowlist } from "./allowlists/no-sql-text-assertion.js"
import { unscopedSqlAllowlist } from "./allowlists/workspace-scoped-sql.js"
import {
  aiProviderImportRestriction,
  dotenvRestrictedImportPattern,
  envAccessRestriction,
  numericEnvParseRestriction,
} from "./patterns.js"
import featureBoundaries from "./rules/feature-boundaries.js"
import noBroadcastSequenceArithmetic from "./rules/no-broadcast-sequence-arithmetic.js"
import noButtonNavigation from "./rules/no-button-navigation.js"
import noComponentApiCalls from "./rules/no-component-api-calls.js"
import noComponentStub from "./rules/no-component-stub.js"
import noDisabledTests from "./rules/no-disabled-tests.js"
import noErrorStatusResponse from "./rules/no-error-status-response.js"
import noModuleMock from "./rules/no-module-mock.js"
import noNaturalLanguageRegex from "./rules/no-natural-language-regex.js"
import noNestedComponentDefinitions from "./rules/no-nested-component-definitions.js"
import noQueryClientGetQueryDataInRender from "./rules/no-queryclient-getquerydata-in-render.js"
import noScrollPositioningEffect from "./rules/no-scroll-positioning-effect.js"
import noSqlTextAssertion from "./rules/no-sql-text-assertion.js"
import requestInputThroughSchema from "./rules/request-input-through-schema.js"
import preferOneObjectAssertion from "./rules/prefer-one-object-assertion.js"
import socketListenerRearmsOnReconnect from "./rules/socket-listener-rearms-on-reconnect.js"
import workspaceScopedSql from "./rules/workspace-scoped-sql.js"
import transactionOwner from "./rules/transaction-owner.js"
import { transactionConnectHolders } from "./allowlists/transaction-owner.js"
import timestampPredicates from "./rules/timestamp-predicates.js"
import { timestampPredicateAllowlist } from "./allowlists/timestamp-predicates.js"
import streamMembersIsNotAccess from "./rules/stream-members-is-not-access.js"
import streamMembershipCalls from "./rules/stream-membership-calls.js"
import { streamMembershipOwners } from "./allowlists/stream-members-is-not-access.js"
import noInlineIdMinting from "./rules/no-inline-id-minting.js"
import noCoalesceRootStreamId from "./rules/no-coalesce-root-stream-id.js"
import noRegexOverContentMarkdown from "./rules/no-regex-over-content-markdown.js"
import mentionIdentityById from "./rules/mention-identity-by-id.js"
import datesViaLibDates from "./rules/dates-via-lib-dates.js"
import noRawMarkdownRender from "./rules/no-raw-markdown-render.js"
import noSuccessToast from "./rules/no-success-toast.js"
import streamLabelOwner from "./rules/stream-label-owner.js"
import messageAnchorOwner from "./rules/message-anchor-owner.js"
import messageWindowOwner from "./rules/message-window-owner.js"
import { messageAnchorOwners } from "./allowlists/message-anchor-owner.js"
import { messageWindowOwners } from "./allowlists/message-window-owner.js"
import noDecryptOptsAssertion from "./rules/no-decrypt-opts-assertion.js"
import thinHandlers from "./rules/thin-handlers.js"
import queryInRepository from "./rules/query-in-repository.js"
import noRowCallInLoopWithBatchSibling from "./rules/no-row-call-in-loop-with-batch-sibling.js"
import { thinHandlerAllowlist } from "./allowlists/thin-handlers.js"
import { queryInRepositoryAllowlist, queryOwners } from "./allowlists/query-in-repository.js"
import { rowCallInLoopAllowlist } from "./allowlists/no-row-call-in-loop-with-batch-sibling.js"
import { processEnvReaders } from "./allowlists/process-env-readers.js"
import noLiteralUnionCast from "./rules/no-literal-union-cast.js"
import bootstrapCacheRead from "./rules/bootstrap-cache-read.js"
import { bootstrapCacheOwners } from "./allowlists/bootstrap-cache-read.js"
import noSilentCatch from "./rules/no-silent-catch.js"
import noDeprecatedTag from "./rules/no-deprecated-tag.js"

export {
  aiProviderImportRestriction,
  buttonSizeRestrictedSyntax,
  decorativeStyleRestrictedSyntax,
  dotenvRestrictedImportPattern,
  floatingUiRestrictedImportPattern,
  lucideRestrictedImportPattern,
  primitiveRestrictedImportPattern,
  radiusRestrictedSyntax,
} from "./patterns.js"
export { componentApiCallAllowlist } from "./allowlists/no-component-api-calls.js"
export { errorStatusResponseAllowlist } from "./allowlists/no-error-status-response.js"
export { scrollPositioningEffectAllowlist } from "./allowlists/no-scroll-positioning-effect.js"
export { sqlTextAssertionAllowlist } from "./allowlists/no-sql-text-assertion.js"
export { componentStubAllowlist } from "./allowlists/no-component-stub.js"
export {
  unscopedSqlAllowlist,
  workspaceIdExemptTables,
  workspaceIdNullableTables,
} from "./allowlists/workspace-scoped-sql.js"
export { transactionConnectHolders } from "./allowlists/transaction-owner.js"
export { timestampPredicateAllowlist } from "./allowlists/timestamp-predicates.js"
export { thinHandlerAllowlist } from "./allowlists/thin-handlers.js"
export { queryInRepositoryAllowlist, queryOwners } from "./allowlists/query-in-repository.js"
export { rowCallInLoopAllowlist } from "./allowlists/no-row-call-in-loop-with-batch-sibling.js"
export { bootstrapCacheOwners, bootstrapCacheReadAllowlist } from "./allowlists/bootstrap-cache-read.js"

const threaPlugin = {
  rules: {
    "no-nested-component-definitions": noNestedComponentDefinitions,
    "no-queryclient-getquerydata-in-render": noQueryClientGetQueryDataInRender,
    "no-button-navigation": noButtonNavigation,
    "no-component-api-calls": noComponentApiCalls,
    "no-disabled-tests": noDisabledTests,
    "no-module-mock": noModuleMock,
    "no-natural-language-regex": noNaturalLanguageRegex,
    "no-sql-text-assertion": noSqlTextAssertion,
    "workspace-scoped-sql": workspaceScopedSql,
    "feature-boundaries": featureBoundaries,
    "request-input-through-schema": requestInputThroughSchema,
    "no-error-status-response": noErrorStatusResponse,
    "prefer-one-object-assertion": preferOneObjectAssertion,
    "no-component-stub": noComponentStub,
    "no-broadcast-sequence-arithmetic": noBroadcastSequenceArithmetic,
    "no-scroll-positioning-effect": noScrollPositioningEffect,
    "socket-listener-rearms-on-reconnect": socketListenerRearmsOnReconnect,
    "transaction-owner": transactionOwner,
    "timestamp-predicates": timestampPredicates,
    "stream-members-is-not-access": streamMembersIsNotAccess,
    "stream-membership-calls": streamMembershipCalls,
    "no-inline-id-minting": noInlineIdMinting,
    "no-coalesce-root-stream-id": noCoalesceRootStreamId,
    "no-regex-over-content-markdown": noRegexOverContentMarkdown,
    "mention-identity-by-id": mentionIdentityById,
    "dates-via-lib-dates": datesViaLibDates,
    "no-raw-markdown-render": noRawMarkdownRender,
    "no-success-toast": noSuccessToast,
    "stream-label-owner": streamLabelOwner,
    "message-anchor-owner": messageAnchorOwner,
    "message-window-owner": messageWindowOwner,
    "no-decrypt-opts-assertion": noDecryptOptsAssertion,
    "thin-handlers": thinHandlers,
    "query-in-repository": queryInRepository,
    "no-row-call-in-loop-with-batch-sibling": noRowCallInLoopWithBatchSibling,
    "no-literal-union-cast": noLiteralUnionCast,
    "bootstrap-cache-read": bootstrapCacheRead,
    "no-silent-catch": noSilentCatch,
    "no-deprecated-tag": noDeprecatedTag,
  },
}

function pathsUnderPackage(allowlist, packageDir) {
  const prefix = `${packageDir}/`
  return Object.keys(allowlist)
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length))
}

export function sqlTextAssertionExemptions(packageDir) {
  return pathsUnderPackage(sqlTextAssertionAllowlist, packageDir)
}

export function unscopedSqlExemptions(packageDir) {
  return pathsUnderPackage(unscopedSqlAllowlist, packageDir)
}

export function errorStatusResponseExemptions(packageDir) {
  return pathsUnderPackage(errorStatusResponseAllowlist, packageDir)
}

export const HTTP_HANDLER_FILES = ["src/**/*handlers.ts", "src/**/routes.ts", "src/**/*-routes.ts"]

export function componentApiCallExemptions(packageDir) {
  return pathsUnderPackage(componentApiCallAllowlist, packageDir)
}

export function scrollPositioningEffectExemptions(packageDir) {
  return pathsUnderPackage(scrollPositioningEffectAllowlist, packageDir)
}

export function timestampPredicateExemptions(packageDir) {
  return pathsUnderPackage(timestampPredicateAllowlist, packageDir)
}

export function streamMembershipOwnerExemptions(packageDir) {
  return pathsUnderPackage(streamMembershipOwners, packageDir)
}

export function messageAnchorOwnerExemptions(packageDir) {
  return pathsUnderPackage(messageAnchorOwners, packageDir)
}

export function messageWindowOwnerExemptions(packageDir) {
  return pathsUnderPackage(messageWindowOwners, packageDir)
}

export function exemptionBlock(paths, ruleNames) {
  if (paths.length === 0 || ruleNames.length === 0) {
    throw new Error(
      `exemptionBlock needs at least one path and one rule (got ${paths.length} paths, rules: ${ruleNames.join(", ") || "none"}). An exemption with nothing left to exempt is dead config: delete the block.`
    )
  }
  return { files: [...paths], rules: Object.fromEntries(ruleNames.map((name) => [name, "off"])) }
}

export function backendPackageLintConfig({ packageDir, parser, tsPlugin, scopeColumn = "workspace_id" }) {
  return [
    {
      files: ["src/**/*.ts"],
      languageOptions: { parser, parserOptions: { ecmaVersion: "latest", sourceType: "module" } },
      plugins: { "@typescript-eslint": tsPlugin, threa: threaPlugin },
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [dotenvRestrictedImportPattern, ...aiProviderImportRestriction.patterns],
            paths: aiProviderImportRestriction.paths,
          },
        ],
      },
    },
    {
      files: ["src/**/*.test.ts"],
      ignores: sqlTextAssertionExemptions(packageDir),
      rules: { "threa/no-sql-text-assertion": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...unscopedSqlExemptions(packageDir)],
      rules: { "threa/workspace-scoped-sql": ["error", { column: scopeColumn }] },
    },
    {
      files: ["src/**/*.ts"],
      rules: { "threa/feature-boundaries": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...errorStatusResponseExemptions(packageDir)],
      rules: { "threa/no-error-status-response": "error" },
    },
    {
      files: HTTP_HANDLER_FILES,
      rules: { "threa/request-input-through-schema": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...transactionOwnerExemptions(packageDir)],
      rules: { "threa/transaction-owner": TRANSACTION_OWNER_RULE },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...timestampPredicateExemptions(packageDir)],
      rules: { "threa/timestamp-predicates": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...streamMembershipOwnerExemptions(packageDir)],
      rules: { "threa/stream-members-is-not-access": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts"],
      rules: { "threa/no-inline-id-minting": "error", "threa/no-coalesce-root-stream-id": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...messageAnchorOwnerExemptions(packageDir)],
      rules: { "threa/message-anchor-owner": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...thinHandlerExemptions(packageDir)],
      rules: { "threa/thin-handlers": "error" },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...queryInRepositoryExemptions(packageDir)],
      rules: { "threa/query-in-repository": QUERY_IN_REPOSITORY_RULE },
    },
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts", ...rowCallInLoopExemptions(packageDir)],
      rules: { "threa/no-row-call-in-loop-with-batch-sibling": "error" },
    },
    ...envAccessBlocks(packageDir),
    {
      files: ["src/**/*.ts"],
      ignores: ["src/**/*.test.ts"],
      rules: { "threa/no-silent-catch": "error" },
    },
  ]
}

export const TRANSACTION_OWNER_RULE = ["error", { connectHolders: Object.keys(transactionConnectHolders) }]

const TRANSACTION_OWNER_PATHS = ["packages/backend-common/src/db/**"]

export function transactionOwnerExemptions(packageDir) {
  return TRANSACTION_OWNER_PATHS.filter((path) => path.startsWith(`${packageDir}/`)).map((path) =>
    path.slice(packageDir.length + 1)
  )
}

export function thinHandlerExemptions(packageDir) {
  return pathsUnderPackage(thinHandlerAllowlist, packageDir)
}

export const QUERY_IN_REPOSITORY_RULE = ["error", { owners: queryOwners }]

export function queryInRepositoryExemptions(packageDir) {
  return pathsUnderPackage(queryInRepositoryAllowlist, packageDir)
}

export function rowCallInLoopExemptions(packageDir) {
  return pathsUnderPackage(rowCallInLoopAllowlist, packageDir)
}

export function envAccessBlocks(packageDir) {
  const readers = pathsUnderPackage(processEnvReaders, packageDir)
  return [
    {
      files: ["src/**/*.ts"],
      rules: { "no-restricted-syntax": ["error", numericEnvParseRestriction, envAccessRestriction] },
    },
    ...(readers.length > 0
      ? [{ files: readers, rules: { "no-restricted-syntax": ["error", numericEnvParseRestriction] } }]
      : []),
    exemptionBlock(["src/**/*.test.ts"], ["no-restricted-syntax"]),
  ]
}

export function bootstrapCacheOwnerPaths(packageDir) {
  return bootstrapCacheOwners
    .filter((path) => path.startsWith(`${packageDir}/`))
    .map((path) => path.slice(packageDir.length + 1))
}

export default threaPlugin
