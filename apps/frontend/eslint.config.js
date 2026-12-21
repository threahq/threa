import tsParser from "@typescript-eslint/parser"
import threaPlugin, {
  bootstrapCacheOwnerPaths,
  buttonSizeRestrictedSyntax,
  componentApiCallExemptions,
  decorativeStyleRestrictedSyntax,
  dotenvRestrictedImportPattern,
  exemptionBlock,
  floatingUiRestrictedImportPattern,
  lucideRestrictedImportPattern,
  primitiveRestrictedImportPattern,
  radiusRestrictedSyntax,
  scrollPositioningEffectExemptions,
} from "../../eslint/threa-plugin.js"

const dbRestrictedImportPattern = {
  regex: "^(@/|(\\.\\./)+)db(/|$)",
  message: "Components must not import database directly (INV-15). Use hooks or context to access data.",
}

const tabsRestrictedImportPattern = {
  regex: "^(@/components/|\\./|(\\.\\./)+(components/)?)ui/(responsive-)?tabs$",
  message: "INV-59: a page's views switch through PageHeaderTabs, whose tabs are links, so the URL holds the view.",
}

const STORAGE_MESSAGE =
  "INV-15: components never touch storage or the network. Go through a hook, store or api/ module."
const STORAGE_GLOBALS = ["localStorage", "sessionStorage", "indexedDB", "fetch"]
const GLOBAL_OBJECTS = ["window", "globalThis", "self"]

const STYLE_SYNTAX = [...decorativeStyleRestrictedSyntax, ...radiusRestrictedSyntax, ...buttonSizeRestrictedSyntax]

const COMPONENTS = ["src/components/**/*.{ts,tsx}", "src/pages/**/*.{ts,tsx}"]
const ICON_DICTIONARY = "src/components/icons.ts"
const COMPONENT_TESTS = ["src/components/**/*.{test,spec}.{ts,tsx}", "src/pages/**/*.{test,spec}.{ts,tsx}"]
const TABS_OWNERS = ["src/components/layout/page-header-tabs.tsx", "src/components/quick-switcher/mode-tabs.tsx"]

const streamRenameRestrictedImportPattern = {
  regex: "^(@/|(\\.{1,2}/)+)(lib/)?(crypto/)?stream-rename$",
  message:
    "Only useRenameStream and useRegenerateTitle seal a stream rename: go through useRenameStream, which owns the unlocked-session gate.",
}
const STREAM_RENAME_SEALERS = [
  "src/hooks/use-rename-stream.ts",
  "src/hooks/use-regenerate-title.ts",
  "src/hooks/**/*.test.{ts,tsx}",
  "src/lib/**/*.test.{ts,tsx}",
]

const useMutationRestrictedImportPath = {
  name: "@tanstack/react-query",
  importNames: ["useMutation"],
  message:
    "INV-71: mutate through useActionMutation (@/hooks/use-action-mutation), which makes each mutation say how its result reaches the actor's screen: showResult, an optimistic onMutate, or resultShownBy.",
}

function restrictedImportPatterns(...patterns) {
  return [
    dotenvRestrictedImportPattern,
    streamRenameRestrictedImportPattern,
    lucideRestrictedImportPattern,
    ...patterns,
  ]
}

function restrictedImports(...patterns) {
  return ["error", { paths: [useMutationRestrictedImportPath], patterns: restrictedImportPatterns(...patterns) }]
}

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
      "no-restricted-imports": restrictedImports(primitiveRestrictedImportPattern, floatingUiRestrictedImportPattern),
      "no-restricted-syntax": ["error", ...STYLE_SYNTAX],
    },
  },
  {
    files: COMPONENTS,
    rules: {
      "no-restricted-imports": restrictedImports(
        dbRestrictedImportPattern,
        primitiveRestrictedImportPattern,
        floatingUiRestrictedImportPattern,
        tabsRestrictedImportPattern
      ),
      "no-restricted-globals": ["error", ...STORAGE_GLOBALS.map((name) => ({ name, message: STORAGE_MESSAGE }))],
      "no-restricted-properties": [
        "error",
        ...GLOBAL_OBJECTS.flatMap((object) =>
          STORAGE_GLOBALS.map((property) => ({ object, property, message: STORAGE_MESSAGE }))
        ),
      ],
      "no-restricted-syntax": [
        "error",
        ...STYLE_SYNTAX,
        {
          selector: "CallExpression[callee.name='getDb'], CallExpression[callee.property.name='getDb']",
          message: "INV-15: components never open the database. Read it through a store hook.",
        },
      ],
    },
  },
  {
    files: ["src/components/**/*.tsx", "src/pages/**/*.tsx"],
    rules: { "threa/no-component-api-calls": "error" },
  },
  exemptionBlock(COMPONENT_TESTS, [
    "no-restricted-globals",
    "no-restricted-properties",
    "no-restricted-syntax",
    "threa/no-component-api-calls",
  ]),
  {
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": restrictedImports(dbRestrictedImportPattern) },
  },
  {
    files: ["src/components/editor/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": restrictedImports(
        dbRestrictedImportPattern,
        primitiveRestrictedImportPattern,
        tabsRestrictedImportPattern
      ),
    },
  },
  {
    files: TABS_OWNERS,
    rules: {
      "no-restricted-imports": restrictedImports(
        dbRestrictedImportPattern,
        primitiveRestrictedImportPattern,
        floatingUiRestrictedImportPattern
      ),
    },
  },
  exemptionBlock(componentApiCallExemptions("apps/frontend"), ["threa/no-component-api-calls"]),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "threa/no-broadcast-sequence-arithmetic": "error" },
  },
  exemptionBlock(["src/sync/contiguity.ts"], ["threa/no-broadcast-sequence-arithmetic"]),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "threa/no-scroll-positioning-effect": "error" },
  },
  exemptionBlock(
    ["src/**/*.test.{ts,tsx}", ...scrollPositioningEffectExemptions("apps/frontend")],
    ["threa/no-scroll-positioning-effect"]
  ),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "threa/socket-listener-rearms-on-reconnect": "error" },
  },
  exemptionBlock(
    ["src/sync/**", "src/calls/**", "src/contexts/socket-context.tsx", "src/**/*.test.{ts,tsx}", "src/test/**"],
    ["threa/socket-listener-rearms-on-reconnect"]
  ),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "threa/no-inline-id-minting": "error" },
  },
  exemptionBlock(["src/lib/ids.ts", "src/**/*.test.{ts,tsx}", "src/test/**"], ["threa/no-inline-id-minting"]),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "threa/no-nested-component-definitions": "error",
      "threa/no-queryclient-getquerydata-in-render": "error",
      "threa/no-button-navigation": "error",
      "threa/dates-via-lib-dates": "error",
      "threa/no-raw-markdown-render": "error",
      "threa/no-success-toast": "error",
    },
  },
  exemptionBlock(
    ["src/**/*.{test,spec}.{ts,tsx}", "src/test/**"],
    [
      "threa/no-button-navigation",
      "threa/dates-via-lib-dates",
      "threa/no-raw-markdown-render",
      "threa/no-success-toast",
    ]
  ),
  exemptionBlock(["src/lib/dates.ts"], ["threa/dates-via-lib-dates"]),
  exemptionBlock(["src/hooks/use-cache-only-query.ts"], ["threa/no-queryclient-getquerydata-in-render"]),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "threa/stream-label-owner": "error" },
  },
  exemptionBlock(["src/lib/streams.ts", "src/**/*.test.{ts,tsx}", "src/test/**"], ["threa/stream-label-owner"]),
  {
    files: STREAM_RENAME_SEALERS,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [useMutationRestrictedImportPath],
          patterns: [
            dotenvRestrictedImportPattern,
            lucideRestrictedImportPattern,
            primitiveRestrictedImportPattern,
            floatingUiRestrictedImportPattern,
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "threa/no-decrypt-opts-assertion": "error" },
  },
  exemptionBlock(["src/lib/crypto/decrypt-context.ts", "src/test/**"], ["threa/no-decrypt-opts-assertion"]),
  {
    files: ["src/hooks/use-action-mutation.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: restrictedImportPatterns(primitiveRestrictedImportPattern, floatingUiRestrictedImportPattern) },
      ],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "threa/bootstrap-cache-read": "error" },
  },
  exemptionBlock(bootstrapCacheOwnerPaths("apps/frontend"), ["threa/bootstrap-cache-read"]),
  {
    files: [
      "src/components/timeline/reminder-picker-sheet.tsx",
      "src/components/timeline/reminder-popover-content.tsx",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...STYLE_SYNTAX,
        {
          selector: "CallExpression[callee.name='getDb'], CallExpression[callee.property.name='getDb']",
          message: "INV-15: components never open the database. Read it through a store hook.",
        },
        ...["MemberExpression[property.name='timezone']", "ObjectPattern > Property[key.name='timezone']"].map(
          (selector) => ({
            selector,
            message:
              "Reminder pickers resolve presets in the device timezone (Intl), never a stored timezone preference: the native date/time inputs are device-local, so a preference timezone shifts every saved reminder.",
          })
        ),
      ],
    },
  },
  exemptionBlock([ICON_DICTIONARY], ["no-restricted-imports"]),
]
