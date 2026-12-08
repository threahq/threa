import tsParser from "@typescript-eslint/parser"
import tsPlugin from "@typescript-eslint/eslint-plugin"
import threaPlugin, { backendPackageLintConfig, dotenvRestrictedImportPattern } from "../../eslint/threa-plugin.js"

export default [
  ...backendPackageLintConfig({ packageDir: "apps/bridge", parser: tsParser, tsPlugin, scopeColumn: "tenant_id" }),
  {
    files: ["tests/**/*.ts", "scripts/**/*.ts"],
    languageOptions: { parser: tsParser, parserOptions: { ecmaVersion: "latest", sourceType: "module" } },
    plugins: { threa: threaPlugin },
    rules: {
      "no-restricted-imports": ["error", { patterns: [dotenvRestrictedImportPattern] }],
    },
  },
  {
    files: ["tests/**/*.test.ts"],
    rules: {
      "threa/no-sql-text-assertion": "error",
    },
  },
]
