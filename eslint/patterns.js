export const dotenvRestrictedImportPattern = {
  group: ["dotenv", "dotenv/config"],
  message: "Bun auto-loads .env. Do not import dotenv in this repo.",
}

export const providerSdkRestrictedImportPattern = {
  group: ["@openrouter/ai-sdk-provider", "@langchain/openai", "openai", "@anthropic-ai/sdk", "anthropic"],
  message: "Import AI provider SDKs only inside src/lib/ai/ai.ts (INV-28). Use createAI elsewhere.",
}

export const testRestrictedProperties = [
  {
    object: "describe",
    property: "skip",
    message: "Do not commit skipped tests (INV-26).",
  },
  {
    object: "describe",
    property: "todo",
    message: "Do not commit todo tests (INV-26).",
  },
  {
    object: "test",
    property: "skip",
    message: "Do not commit skipped tests (INV-26).",
  },
  {
    object: "test",
    property: "todo",
    message: "Do not commit todo tests (INV-26).",
  },
  {
    object: "it",
    property: "skip",
    message: "Do not commit skipped tests (INV-26).",
  },
  {
    object: "it",
    property: "todo",
    message: "Do not commit todo tests (INV-26).",
  },
  {
    object: "mock",
    property: "module",
    message: "Avoid mock.module(); prefer scoped spyOn patterns (INV-48).",
  },
]

export const viMockRestrictedSyntax = {
  selector: "CallExpression[callee.type='MemberExpression'][callee.object.name='vi'][callee.property.name='mock']",
  message: "Avoid vi.mock(); prefer scoped spyOn patterns (INV-48).",
}
