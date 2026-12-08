export const dotenvRestrictedImportPattern = {
  group: ["dotenv", "dotenv/config"],
  message: "Bun auto-loads .env. Do not import dotenv in this repo.",
}

export const providerSdkRestrictedImportPattern = {
  group: ["@openrouter/ai-sdk-provider", "@langchain/openai", "openai", "@anthropic-ai/sdk", "anthropic"],
  message: "Import AI provider SDKs only inside src/lib/ai/ai.ts (INV-28). Use createAI elsewhere.",
}
