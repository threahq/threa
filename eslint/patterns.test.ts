import { expect, test } from "bun:test"
import { Linter } from "eslint"
import tsParser from "@typescript-eslint/parser"
import {
  aiProviderImportRestriction,
  decorativeStyleRestrictedSyntax,
  lucideRestrictedImportPattern,
  radiusRestrictedSyntax,
} from "./patterns.js"

const CASES = [
  { code: "import { generateText } from 'ai'", flagged: true, why: "a model call from ai" },
  { code: "import { embedMany as many } from 'ai'", flagged: true, why: "an aliased model call" },
  { code: "import * as sdk from 'ai'", flagged: true, why: "a namespace import of ai" },
  { code: "export { streamText } from 'ai'", flagged: true, why: "a re-export of a model call" },
  { code: "import { createOpenRouter } from '@openrouter/ai-sdk-provider'", flagged: true, why: "OpenRouter's SDK" },
  { code: "import { createAnthropic } from '@ai-sdk/anthropic'", flagged: true, why: "an @ai-sdk provider" },
  { code: "import OpenAI from 'openai'", flagged: true, why: "the OpenAI SDK" },
  { code: "import Anthropic from '@anthropic-ai/sdk'", flagged: true, why: "the Anthropic SDK" },
  { code: "import { tool, APICallError, RetryError } from 'ai'", flagged: false, why: "tool and error classes" },
  { code: "import type { LanguageModel, ModelMessage } from 'ai'", flagged: false, why: "type imports" },
]

test("aiProviderImportRestriction flags provider SDKs and ai's model calls under ESLint", () => {
  const linter = new Linter()
  const actual = CASES.map(({ code, why }) => {
    const messages = linter.verify(
      code,
      [
        {
          files: ["**/*.ts"],
          languageOptions: {
            parser: tsParser as Linter.Parser,
            parserOptions: { ecmaVersion: "latest", sourceType: "module" },
          },
          rules: { "no-restricted-imports": ["error", aiProviderImportRestriction] },
        },
      ],
      { filename: "case.ts" }
    )
    return { why, flagged: messages.some((message) => message.ruleId === "no-restricted-imports") }
  })

  expect(actual).toEqual(CASES.map(({ why, flagged }) => ({ why, flagged })))
})

const DECORATION_CASES = [
  { code: 'import { Sparkles as S } from "lucide-react"', flagged: true, why: "an aliased sparkle icon" },
  { code: 'const c = "animate-ping"', flagged: true, why: "a ping animation" },
  { code: 'const c = "md:blur-3xl"', flagged: true, why: "a glow blur" },
  { code: 'const c = "backdrop-blur-3xl blur-sm"', flagged: false, why: "a backdrop and a small blur" },
  { code: 'const c = "text-xs uppercase tracking-wide"', flagged: true, why: "a tracked uppercase eyebrow" },
  { code: "const c = `${a} · ${b}`", flagged: true, why: "a middle dot in a template" },
  { code: "const e = <p>A &middot; B</p>", flagged: true, why: "a middle dot entity in JSX" },
  { code: 'const m = "•".repeat(8)', flagged: false, why: "a repeated mask" },
  { code: 'const m = "sk_••••"', flagged: false, why: "a key mask" },
  { code: 'const e = <input placeholder="••••••••" />', flagged: false, why: "a password placeholder" },
  { code: 'const t = "Quiet mode, Settings → Notifications"', flagged: false, why: "a feature name and a path arrow" },
]

test("decorativeStyleRestrictedSyntax flags decoration and leaves masks and functional text alone", () => {
  const linter = new Linter()
  const actual = DECORATION_CASES.map(({ code, why }) => {
    const messages = linter.verify(
      code,
      [
        {
          files: ["**/*.tsx"],
          languageOptions: {
            parser: tsParser as Linter.Parser,
            parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } },
          },
          rules: { "no-restricted-syntax": ["error", ...decorativeStyleRestrictedSyntax] },
        },
      ],
      { filename: "case.tsx" }
    )
    return { why, flagged: messages.some((message) => message.ruleId === "no-restricted-syntax") }
  })

  expect(actual).toEqual(DECORATION_CASES.map(({ why, flagged }) => ({ why, flagged })))
})

const ICON_CASES = [
  { code: 'import { Hash } from "lucide-react"', flagged: true, why: "a glyph straight from lucide" },
  { code: 'import type { LucideIcon } from "lucide-react"', flagged: true, why: "lucide's icon type" },
  {
    code: 'export { Hash as ChannelIcon } from "lucide-react"',
    flagged: true,
    why: "a re-export outside the dictionary",
  },
  { code: 'import { ChannelIcon } from "@/components/icons"', flagged: false, why: "a concept from the dictionary" },
  { code: 'import { icons } from "lucide-react-extras"', flagged: false, why: "a package that only shares the prefix" },
]

test("lucideRestrictedImportPattern sends icon imports through the dictionary", () => {
  const linter = new Linter()
  const actual = ICON_CASES.map(({ code, why }) => {
    const messages = linter.verify(
      code,
      [
        {
          files: ["**/*.ts"],
          languageOptions: {
            parser: tsParser as Linter.Parser,
            parserOptions: { ecmaVersion: "latest", sourceType: "module" },
          },
          rules: { "no-restricted-imports": ["error", { patterns: [lucideRestrictedImportPattern] }] },
        },
      ],
      { filename: "case.ts" }
    )
    return { why, flagged: messages.some((message) => message.ruleId === "no-restricted-imports") }
  })

  expect(actual).toEqual(ICON_CASES.map(({ why, flagged }) => ({ why, flagged })))
})

const RADIUS_CASES = [
  { code: 'const c = "rounded-md border"', flagged: true, why: "a default radius name" },
  { code: 'const c = "px-1 rounded"', flagged: true, why: "the bare default radius" },
  { code: 'const c = "sm:rounded-2xl"', flagged: true, why: "a default name behind a variant" },
  { code: 'const c = "rounded-l-lg"', flagged: true, why: "a default name on one side" },
  { code: 'const c = "rounded-[10px]"', flagged: true, why: "an arbitrary radius" },
  { code: "const c = `rounded-${size}`", flagged: true, why: "a radius name built at runtime" },
  { code: 'const c = "!rounded-sm"', flagged: true, why: "an important default name" },
  { code: 'const c = "rounded-control border"', flagged: false, why: "a scale token" },
  {
    code: 'const c = "rounded-none rounded-r-surface sm:rounded-sheet"',
    flagged: false,
    why: "tokens on sides and variants",
  },
  { code: 'const c = "h-2 w-2 rounded-[2px]"', flagged: false, why: "an allowlisted geometry value" },
  { code: 'const c = "rounded-full rounded-t-inline"', flagged: false, why: "full and a side token" },
  { code: "const r = roundedRect(box, 4)", flagged: false, why: "an identifier that starts with rounded" },
]

test("radiusRestrictedSyntax keeps radii on the named scale", () => {
  const linter = new Linter()
  const actual = RADIUS_CASES.map(({ code, why }) => {
    const messages = linter.verify(
      code,
      [
        {
          files: ["**/*.ts"],
          languageOptions: {
            parser: tsParser as Linter.Parser,
            parserOptions: { ecmaVersion: "latest", sourceType: "module" },
          },
          rules: { "no-restricted-syntax": ["error", ...radiusRestrictedSyntax] },
        },
      ],
      { filename: "case.ts" }
    )
    return { why, flagged: messages.some((message) => message.ruleId === "no-restricted-syntax") }
  })

  expect(actual).toEqual(RADIUS_CASES.map(({ why, flagged }) => ({ why, flagged })))
})
