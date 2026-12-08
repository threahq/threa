import tsParser from "@typescript-eslint/parser"
import { dotenvRestrictedImportPattern } from "../../eslint/threa-plugin.js"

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
]
