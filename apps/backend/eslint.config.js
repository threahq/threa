import tsParser from "@typescript-eslint/parser"
import tsPlugin from "@typescript-eslint/eslint-plugin"
import threaPlugin, {
  HTTP_HANDLER_FILES,
  aiProviderImportRestriction,
  dotenvRestrictedImportPattern,
  errorStatusResponseExemptions,
  sqlTextAssertionExemptions,
  unscopedSqlExemptions,
  TRANSACTION_OWNER_RULE,
  timestampPredicateExemptions,
  streamMembershipOwnerExemptions,
  messageAnchorOwnerExemptions,
  messageWindowOwnerExemptions,
  thinHandlerExemptions,
  QUERY_IN_REPOSITORY_RULE,
  queryInRepositoryExemptions,
  rowCallInLoopExemptions,
  envAccessBlocks,
} from "../../eslint/threa-plugin.js"

export default [
  {
    files: ["src/**/*.ts", "tests/**/*.ts", "evals/**/*.ts", "scripts/**/*.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
      threa: threaPlugin,
    },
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
    files: ["evals/**/*.ts"],
    ignores: [
      "evals/framework/runner.ts",
      "evals/framework/eval-config-resolver.ts",
      "evals/framework/eval-config-resolver.test.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            dotenvRestrictedImportPattern,
            ...aiProviderImportRestriction.patterns,
            {
              group: ["**/lib/ai/static-config-resolver"],
              message:
                "Take the run's ctx.configResolver (or ctx.baseConfigResolver): a self-built resolver drops -m and YAML overrides (INV-45).",
            },
          ],
          paths: aiProviderImportRestriction.paths,
        },
      ],
    },
  },

  // eslint/ratchets/no-sql-text-assertion.test.ts, which is what stops them
  {
    files: ["src/**/*.{test,spec}.ts"],
    ignores: sqlTextAssertionExemptions("apps/backend"),
    rules: {
      "threa/no-sql-text-assertion": "error",
    },
  },

  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/db/migrations/**", ...unscopedSqlExemptions("apps/backend")],
    rules: {
      "threa/workspace-scoped-sql": "error",
    },
  },

  {
    files: ["src/**/*.ts"],
    rules: {
      "threa/feature-boundaries": [
        "error",
        {
          exemptions: {
            "lib/ai/static-config-resolver.ts": "aggregates the AI configs every feature declares",
            "lib/outbox/audiences.ts": "reads which guests see a person (features/workspaces) for socket routing",
            "lib/outbox/audiences.test.ts": "spies on the features/workspaces guest lookup audiences.ts calls",
            "lib/outbox/broadcast-handler.ts":
              "resolves memberId to userId for socket routing and sequences client-routed events into the sync log",
            "lib/outbox/broadcast-handler.test.ts":
              "seeds the features/workspaces and features/sync lookups the handler calls",
            "lib/outbox/room-eviction.ts":
              "rechecks stream and doc access to take sockets out of rooms their user can no longer read",
            "lib/outbox/repository.ts": "outbox payload types and the shared-message envelope schema are domain types",
          },
        },
      ],
    },
  },

  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...errorStatusResponseExemptions("apps/backend")],
    rules: {
      "threa/no-error-status-response": "error",
    },
  },

  {
    files: HTTP_HANDLER_FILES,
    rules: {
      "threa/request-input-through-schema": "error",
    },
  },

  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: { "threa/transaction-owner": TRANSACTION_OWNER_RULE },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...timestampPredicateExemptions("apps/backend")],
    rules: {
      "threa/timestamp-predicates": "error",
    },
  },

  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...streamMembershipOwnerExemptions("apps/backend")],
    rules: {
      "threa/stream-members-is-not-access": "error",
    },
  },

  {
    files: ["src/features/**/*.ts"],
    ignores: ["src/features/streams/**", "src/**/*.test.ts"],
    rules: {
      "threa/stream-membership-calls": "error",
    },
  },

  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "threa/no-inline-id-minting": "error",
      "threa/no-coalesce-root-stream-id": "error",
    },
  },

  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...messageAnchorOwnerExemptions("apps/backend")],
    rules: { "threa/message-anchor-owner": "error" },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...messageWindowOwnerExemptions("apps/backend")],
    rules: { "threa/message-window-owner": "error" },
  },

  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...thinHandlerExemptions("apps/backend")],
    rules: { "threa/thin-handlers": "error" },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...queryInRepositoryExemptions("apps/backend")],
    rules: { "threa/query-in-repository": QUERY_IN_REPOSITORY_RULE },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", ...rowCallInLoopExemptions("apps/backend")],
    rules: { "threa/no-row-call-in-loop-with-batch-sibling": "error" },
  },
  ...envAccessBlocks("apps/backend"),
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: { "threa/no-silent-catch": "error" },
  },
]
