import { expect, test } from "bun:test"
import { Linter } from "eslint"
import tsParser from "@typescript-eslint/parser"
import { aiProviderImportRestriction } from "./patterns.js"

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
