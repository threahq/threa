import controlPlane from "./apps/control-plane/eslint.config.js"
import frontend from "./apps/frontend/eslint.config.js"
import backoffice from "./apps/backoffice/eslint.config.js"
import dbReadProxy from "./apps/db-read-proxy/eslint.config.js"
import enclave from "./apps/enclave/eslint.config.js"
import { OXLINT_JS_PLUGINS } from "./eslint/lib/oxlint"
import {
  aiProviderImportRestriction,
  componentStubAllowlist,
  dotenvRestrictedImportPattern,
  exemptionBlock,
} from "./eslint/threa-plugin.js"

export const COMPONENT_TEST_FILES = [
  "apps/frontend/src/**/*.{test,spec}.{ts,tsx}",
  "apps/frontend/src/test/**/*.{ts,tsx}",
  "apps/backoffice/src/**/*.{test,spec}.{ts,tsx}",
]

const TEST_FILES = ["**/*.{test,spec}.{ts,tsx}", "**/tests/**/*.{ts,tsx}", "**/src/test/**/*.{ts,tsx}"]

const MENTION_IDENTITY_FILES = [
  "apps/backend/src/**/*.ts",
  "apps/memory/src/**/*.ts",
  "packages/memory/src/**/*.ts",
  "packages/record/src/**/*.ts",
  "packages/agent-runtime/src/**/*.ts",
]

const OXLINT_PACKAGE_SOURCES = ["agent-runtime", "cli", "crypto", "prosemirror", "types"].map(
  (name) => `packages/${name}/src/**/*.ts`
)

const apps = [
  ["control-plane", controlPlane],
  ["frontend", frontend],
  ["backoffice", backoffice],
  ["db-read-proxy", dbReadProxy],
  ["enclave", enclave],
] as const

const CONVERTIBLE_KEYS = new Set(["files", "rules", "languageOptions", "plugins"])

function convertRuleName(name: string) {
  return name === "no-nested-ternary" || name === "no-restricted-syntax" ? `eslint-compat/${name}` : name
}

export function appOverrides(app: string, config: ReadonlyArray<Record<string, unknown>>) {
  return config.map((entry, index) => {
    const dropped = Object.keys(entry).filter((key) => !CONVERTIBLE_KEYS.has(key))
    const { files, rules } = entry as { files?: string[]; rules?: Record<string, unknown> }
    if (dropped.length > 0 || !files || !rules) {
      throw new Error(
        `apps/${app}/eslint.config.js entry ${index} cannot be converted to an oxlint override: ` +
          `${dropped.length > 0 ? `oxlint drops ${dropped.join(", ")}` : "it needs both files and rules"}. ` +
          `Exempt files with a later block from exemptionBlock() (eslint/threa-plugin.js) that turns the rule off.`
      )
    }
    return {
      files: files.map((pattern) => `apps/${app}/${pattern}`),
      rules: Object.fromEntries(Object.entries(rules).map(([name, rule]) => [convertRuleName(name), rule])),
    }
  })
}

export default {
  plugins: [],
  categories: { correctness: "off" },
  options: { reportUnusedDisableDirectives: "warn" },
  jsPlugins: OXLINT_JS_PLUGINS,
  overrides: [
    {
      files: ["**/*.{ts,tsx,mts,cts,astro}"],
      rules: { "eslint-compat/no-nested-ternary": "error" },
    },
    {
      files: ["**/*.{ts,tsx,mts,cts}"],
      rules: {
        "no-unused-vars": [
          "error",
          { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none", ignoreRestSiblings: true },
        ],
        "threa/no-module-mock": "error",
        "threa/no-natural-language-regex": "error",
      },
    },
    {
      files: TEST_FILES,
      rules: { "threa/no-disabled-tests": "error", "threa/prefer-one-object-assertion": "error" },
    },
    {
      files: ["tests/**/*.{ts,tsx}"],
      env: { browser: true, node: true, es2024: true },
      globals: { Bun: "readonly" },
      rules: { "no-undef": "error" },
    },
    ...apps.flatMap(([app, config]) => appOverrides(app, config)),
    {
      files: ["packages/agent-runtime/src/**/*.ts"],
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
    exemptionBlock(
      ["packages/agent-runtime/src/ai/ai.ts", "packages/agent-runtime/src/ai/ai-sink.test.ts"],
      ["no-restricted-imports"]
    ),
    {
      files: COMPONENT_TEST_FILES,
      rules: { "threa/no-component-stub": "error" },
    },
    exemptionBlock(Object.keys(componentStubAllowlist), ["threa/no-component-stub"]),
    {
      files: ["apps/frontend/src/**"],
      plugins: ["react"],
      rules: { "react/rules-of-hooks": "error" },
    },
    {
      files: [
        "apps/frontend/src/components/trace/trace-dialog.tsx",
        "apps/frontend/src/hooks/use-shared-message-source.test.tsx",
      ],
      plugins: ["react"],
      rules: { "react/rules-of-hooks": "off" },
    },
    {
      files: ["apps/memory/src/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [{ group: ["**/apps/backend/**"], message: "The memory service never imports Threa's backend." }],
          },
        ],
        "threa/workspace-scoped-sql": "error",
      },
    },
    {
      files: ["apps/bridge/src/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["**/apps/**", "@threahq/memory", "@threahq/record"],
                message: "The bridge talks to memory only over HTTP, through the ingest contract in @threahq/types.",
              },
            ],
          },
        ],
        "threa/workspace-scoped-sql": ["error", { column: "tenant_id" }],
      },
    },
    {
      files: ["**/*.{ts,tsx,mts,cts}"],
      rules: { "threa/no-regex-over-content-markdown": "error" },
    },
    exemptionBlock(
      [...TEST_FILES, "packages/prosemirror/**", "packages/cli/**"],
      ["threa/no-regex-over-content-markdown"]
    ),
    {
      files: MENTION_IDENTITY_FILES,
      rules: { "threa/mention-identity-by-id": "error" },
    },
    exemptionBlock([...TEST_FILES, "apps/backend/src/features/mentions/**"], ["threa/mention-identity-by-id"]),
    {
      files: ["**/src/**/*.{ts,tsx}"],
      rules: { "threa/no-literal-union-cast": "error" },
    },
    {
      files: OXLINT_PACKAGE_SOURCES,
      rules: { "threa/no-silent-catch": "error" },
    },
    exemptionBlock(TEST_FILES, ["threa/no-silent-catch"]),
  ],
}
