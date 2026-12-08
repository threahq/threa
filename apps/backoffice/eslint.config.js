import tsParser from "@typescript-eslint/parser"
import threaPlugin, {
  dotenvRestrictedImportPattern,
  floatingUiRestrictedImportPattern,
  primitiveRestrictedImportPattern,
} from "../../eslint/threa-plugin.js"

/**
 * ESLint config for the Threa backoffice app.
 *
 * Mirrors the main frontend's rules minus the persistence invariants: the
 * backoffice has no IndexedDB/Dexie layer, so the `@/db` restriction is
 * unnecessary. The shared no-nested-component-definitions rule stays.
 */
export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      threa: threaPlugin,
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            dotenvRestrictedImportPattern,
            primitiveRestrictedImportPattern,
            floatingUiRestrictedImportPattern,
          ],
        },
      ],
    },
  },
  {
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", { patterns: [dotenvRestrictedImportPattern] }] },
  },

  {
    files: ["src/components/**/*.{ts,tsx}", "src/pages/**/*.{ts,tsx}"],
    rules: {
      "threa/no-nested-component-definitions": "error",
      "threa/no-queryclient-getquerydata-in-render": "error",
    },
  },
]
