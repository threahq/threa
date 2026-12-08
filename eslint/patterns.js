export const dotenvRestrictedImportPattern = {
  group: ["dotenv", "dotenv/config"],
  message: "Bun auto-loads .env. Do not import dotenv in this repo.",
}

const aiProviderMessage =
  "Reach a model through createAI: only packages/agent-runtime/src/ai/ai.ts imports provider SDKs or the model-calling functions of `ai` (INV-28)."

const aiModelCallingImports = [
  "generateText",
  "streamText",
  "generateObject",
  "streamObject",
  "embed",
  "embedMany",
  "generateImage",
  "generateSpeech",
  "transcribe",
  "streamTranscribe",
  "experimental_streamTranscribe",
  "experimental_generateVideo",
  "rerank",
  "streamLanguageModelCall",
  "ToolLoopAgent",
  "Experimental_Agent",
]

export const aiProviderImportRestriction = {
  patterns: [
    {
      group: [
        "@ai-sdk/*",
        "@openrouter/*",
        "openai",
        "openai/*",
        "@anthropic-ai/*",
        "anthropic",
        "@langchain/openai",
        "@langchain/anthropic",
      ],
      message: aiProviderMessage,
    },
  ],
  paths: [{ name: "ai", importNames: aiModelCallingImports, message: aiProviderMessage }],
}

export const primitiveRestrictedImportPattern = {
  regex: "^(@radix-ui/|cmdk$|vaul$|react-day-picker$|input-otp$|embla-carousel-react$)",
  message: "INV-14: wrap the primitive in components/ui and import the wrapper.",
}

export const floatingUiRestrictedImportPattern = {
  regex: "^@floating-ui/",
  message:
    "INV-14: floating-ui positioning lives in components/editor; elsewhere use the Popover or Tooltip in components/ui.",
}
