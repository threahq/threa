import tsParser from "@typescript-eslint/parser"
import { dotenvRestrictedImportPattern } from "../../eslint/threa-plugin.js"

/**
 * ESLint configuration for the enclave service.
 *
 * - Runtime: do not import dotenv (Bun loads .env automatically)
 */
export default [
  {
    files: ["src/**/*.ts"],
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
]
