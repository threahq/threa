import tsParser from "@typescript-eslint/parser"
import threaPlugin, {
  HTTP_HANDLER_FILES,
  dotenvRestrictedImportPattern,
  errorStatusResponseExemptions,
  exemptionBlock,
  TRANSACTION_OWNER_RULE,
} from "../../eslint/threa-plugin.js"

/**
 * ESLint configuration for the control plane.
 *
 * Enforces AGENTS.md invariants with clean syntactic signals:
 * - Runtime: do not import dotenv (Bun loads .env automatically)
 */
export default [
  {
    files: ["src/**/*.ts", "tests/**/*.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [dotenvRestrictedImportPattern],
        },
      ],
    },
  },

  {
    files: ["src/**/*.ts"],
    rules: { "threa/feature-boundaries": "error" },
  },

  {
    files: ["src/**/*.ts"],
    plugins: { threa: threaPlugin },
    rules: {
      "threa/no-error-status-response": "error",
    },
  },
  exemptionBlock(
    ["src/**/*.test.ts", ...errorStatusResponseExemptions("apps/control-plane")],
    ["threa/no-error-status-response"]
  ),

  {
    files: HTTP_HANDLER_FILES,
    plugins: { threa: threaPlugin },
    rules: {
      "threa/request-input-through-schema": "error",
    },
  },

  {
    files: ["src/**/*.ts"],
    plugins: { threa: threaPlugin },
    rules: { "threa/transaction-owner": TRANSACTION_OWNER_RULE },
  },
  exemptionBlock(["src/**/*.test.ts"], ["threa/transaction-owner"]),
]
