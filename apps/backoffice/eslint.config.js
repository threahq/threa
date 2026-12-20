import tsParser from "@typescript-eslint/parser"
import threaPlugin, {
  decorativeStyleRestrictedSyntax,
  dotenvRestrictedImportPattern,
  exemptionBlock,
  floatingUiRestrictedImportPattern,
  primitiveRestrictedImportPattern,
} from "../../eslint/threa-plugin.js"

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
      "no-restricted-syntax": ["error", ...decorativeStyleRestrictedSyntax],
    },
  },
  {
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", { patterns: [dotenvRestrictedImportPattern] }] },
  },

  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "threa/no-nested-component-definitions": "error",
      "threa/no-queryclient-getquerydata-in-render": "error",
      "threa/no-button-navigation": "error",
      "threa/no-raw-markdown-render": "error",
      "threa/no-success-toast": "error",
    },
  },
  exemptionBlock(
    ["src/**/*.{test,spec}.{ts,tsx}", "src/test/**"],
    ["threa/no-button-navigation", "threa/no-raw-markdown-render", "threa/no-success-toast"]
  ),
]
