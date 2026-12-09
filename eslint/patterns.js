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

const ENV_OBJECT = "[object.object.name=/^(process|Bun)$/][object.property.name='env']"
const NUMBER_PARSE =
  "CallExpression:matches([callee.name=/^(Number|parseInt|parseFloat)$/], [callee.object.name='Number'][callee.property.name=/^(parseInt|parseFloat)$/])"

export const numericEnvParseRestriction = {
  selector: [
    `${NUMBER_PARSE} MemberExpression${ENV_OBJECT}`,
    `${NUMBER_PARSE} MemberExpression[object.name='env']`,
    `UnaryExpression[operator='+'] MemberExpression${ENV_OBJECT}`,
    "UnaryExpression[operator='+'] MemberExpression[object.name='env']",
  ].join(", "),
  message:
    "INV-12: parse a numeric env var with readPositiveInt or readNonNegativeInt from @threahq/backend-common. `Number(x) || fallback` runs the fallback for a typo and ignores a deliberate 0.",
}

export const envAccessRestriction = {
  selector: [
    "MemberExpression[object.name=/^(process|Bun)$/][property.name='env']",
    "MemberExpression[object.name=/^(process|Bun)$/][property.value='env']",
    "VariableDeclarator[init.name=/^(process|Bun)$/] > ObjectPattern > Property[key.name='env']",
    "MemberExpression[object.type='MetaProperty'][property.name='env']",
  ].join(", "),
  message:
    "INV-12: read the environment in the app's config module (apps/backend/src/lib/env.ts, apps/control-plane/src/config.ts) and pass the value in. Reasoned exceptions live in eslint/allowlists/process-env-readers.js.",
}
