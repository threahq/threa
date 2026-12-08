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
} satisfies Record<string, OxlintFixtureCase>
