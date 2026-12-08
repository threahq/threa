import tsParser from "@typescript-eslint/parser"
import tsPlugin from "@typescript-eslint/eslint-plugin"
import threaPlugin, {
  aiProviderImportRestriction,
  dotenvRestrictedImportPattern,
  sqlTextAssertionExemptions,
  unscopedSqlExemptions,
} from "../../eslint/threa-plugin.js"

/**
 * ESLint configuration for Threa backend.
 *
 * Enforces AGENTS.md invariants with clean syntactic signals:
 * - Runtime: do not import dotenv (Bun loads .env automatically)
 * - INV-28: raw provider SDK imports stay inside the AI wrapper
 * - INV-51: lib/ is infrastructure — must not import from features/
 * - INV-52: Features import other features only through barrels (index.ts)
 */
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

  // INV-51: lib/ cannot import from features/ (infrastructure must not depend on domain logic)
  // Exceptions:
  //   static-config-resolver.ts — aggregates AI configs from all features
  //   outbox/broadcast-handler — resolves memberId→userId for socket routing and
  //     sequences client-routed events into the sync log (features/sync)
  //   outbox/audiences — reads which guests see a person (features/workspaces) for socket routing
  //   outbox/room-eviction — rechecks stream and doc access (features/streams, workspaces, sharing) to take
  //     sockets out of rooms their user can no longer read
  //   outbox/repository — outbox payload types reference domain types (type-only, no runtime dep)
  {
    files: ["src/lib/**/*.ts"],
    ignores: [
      "src/lib/ai/static-config-resolver.ts",
      "src/lib/outbox/audiences.ts",
      "src/lib/outbox/audiences.test.ts",
      "src/lib/outbox/broadcast-handler.ts",
      "src/lib/outbox/room-eviction.ts",
      "src/lib/outbox/broadcast-handler.test.ts",
      "src/lib/outbox/repository.ts",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            dotenvRestrictedImportPattern,
            ...aiProviderImportRestriction.patterns,
            {
              group: ["**/features/*", "**/features/**"],
              message:
                "lib/ is infrastructure — it must not import from features/ (INV-51). Move shared code to lib/ or invert the dependency.",
            },
          ],
          paths: aiProviderImportRestriction.paths,
        },
      ],
    },
  },

  // INV-52: Features import other features only through barrels (index.ts)
  // Uses explicit feature names because relative imports between features
  // (e.g., ../../attachments/excel/config) don't contain "features/" in the path.
  // Pattern `**/name/**` blocks internals but allows barrel imports (`**/name`)
  // since trailing /** requires at least one more path segment.
  {
    files: ["src/features/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            dotenvRestrictedImportPattern,
            ...aiProviderImportRestriction.patterns,
            {
              group: [
                "**/streams/**",
                "**/memos/**",
                "**/attachments/**",
                "**/conversations/**",
                "**/agents/**",
                "**/messaging/**",
                "**/search/**",
                "**/workspaces/**",
                "**/commands/**",
                "**/ai-usage/**",
                "**/emoji/**",
                "**/user-preferences/**",
              ],
              message: "Import from feature barrels only (features/x/index.ts), not internals (INV-52).",
            },
          ],
          paths: aiProviderImportRestriction.paths,
        },
      ],
    },
  },

  // INV-68: SQL correctness is verified against a real schema, never by
  // asserting on the query text a repository emits. The files below predate the
  // rule; their counts are frozen in `sqlTextAssertionAllowlist` and enforced by
  // eslint/ratchets/no-sql-text-assertion.test.ts, which is what stops them
  // growing (ESLint can only see a violation, not that one was removed).
  {
    files: ["src/**/*.{test,spec}.ts"],
    ignores: sqlTextAssertionExemptions("apps/backend"),
    rules: {
      "threa/no-sql-text-assertion": "error",
    },
  },

  // INV-8: every statement constrains workspace_id on the workspace-scoped tables it touches.
  // Files in `unscopedSqlAllowlist` predate the rule; eslint/ratchets/workspace-scoped-sql.test.ts holds each to its frozen count.
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/db/migrations/**", ...unscopedSqlExemptions("apps/backend")],
    rules: {
      "threa/workspace-scoped-sql": "error",
    },
  },
]
