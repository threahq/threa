import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "packages/agent-runtime/src/runtime/raw-call.ts": {
    source: "import { generateText } from 'ai'\nexport const call = generateText",
    rule: "no-restricted-imports",
  },
  "packages/agent-runtime/src/runtime/sdk-namespace.ts": {
    source: "import * as sdk from 'ai'\nexport const call = sdk",
    rule: "no-restricted-imports",
  },
  "packages/agent-runtime/src/runtime/provider.ts": {
    source: "import { createAnthropic } from '@ai-sdk/anthropic'\nexport const provider = createAnthropic",
    rule: "no-restricted-imports",
  },
  "packages/agent-runtime/src/tools/tool-definition.ts": {
    source:
      "import { tool, APICallError, type LanguageModel } from 'ai'\nexport const parts: [typeof tool, typeof APICallError, LanguageModel?] = [tool, APICallError]",
  },
  "packages/agent-runtime/src/ai/ai.ts": {
    source:
      "import { generateText } from 'ai'\nimport { createOpenRouter } from '@openrouter/ai-sdk-provider'\nexport const parts = [generateText, createOpenRouter]",
  },
  "packages/agent-runtime/src/ai/ai-sink.test.ts": {
    source: "import * as aiSdk from 'ai'\nexport const sdk = aiSdk",
  },
  "apps/enclave/src/agent/raw-provider.ts": {
    source: "import { createOpenRouter } from '@openrouter/ai-sdk-provider'\nexport const provider = createOpenRouter",
    rule: "no-restricted-imports",
  },
  "apps/enclave/src/agent/stream-call.ts": {
    source: "import { streamText } from 'ai'\nexport const call = streamText",
    rule: "no-restricted-imports",
  },
  "apps/enclave/src/agent/intent.ts": {
    source: "export const isStop = (text: string) => /\\b(stop|cancel|abort)\\b/i.test(text)",
    rule: "threa/no-natural-language-regex",
  },
  "packages/agent-runtime/src/runtime/injection.ts": {
    source: "export const flagged = (text: string) => /\\b(ignore|disregard|override)\\b/i.test(text)",
    rule: "threa/no-natural-language-regex",
  },
  "packages/agent-runtime/src/runtime/redact.ts": {
    source: "export const secret = /\\b(token|secret|password)\\s*[:=]\\s*\\S+/gi",
  },
  "apps/frontend/src/lib/asks-question.ts": {
    source: "export const asks = (text: string) => /\\b(what|which|could you)\\b/i.test(text)",
    rule: "threa/no-natural-language-regex",
  },
  "apps/backend/evals/suites/judge/heuristic.ts": {
    source: "export const agrees = new RegExp('\\\\b(yes|sure|agreed)\\\\b', 'i')",
    rule: "threa/no-natural-language-regex",
  },
  "extensions/pi-remote/src/allowed-intent.ts": {
    source:
      "// eslint-disable-next-line threa/no-natural-language-regex -- machine-generated status words\nexport const done = /\\b(passed|failed)\\b/",
  },
} satisfies Record<string, OxlintFixtureCase>
