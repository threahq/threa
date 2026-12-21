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

export const lucideRestrictedImportPattern = {
  regex: "^lucide-react$",
  message:
    "Import icons from @/components/icons, which gives each concept one glyph (DESIGN.md, Icons). A new glyph or concept goes there first.",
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

function classPattern(regex, message) {
  return [
    { selector: `Literal[value=${regex}]`, message },
    { selector: `TemplateElement[value.raw=${regex}]`, message },
  ]
}

const radiusGeometryAllowlist = {
  "rounded-[1px]": "softens the 8px rotated square that draws a tooltip arrow",
  "rounded-[2px]":
    "chart swatches and the conversation strip's segment bar: marks under 10px that 4px would turn into circles",
  "rounded-[inherit]": "the ScrollArea viewport takes whatever radius its root has",
}

const RADIUS_SIDES = "(-(t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee))?"
const RADIUS_ALLOWED = [
  "none",
  "full",
  "inline",
  "control",
  "surface",
  "sheet",
  ...Object.keys(radiusGeometryAllowlist).map((name) => name.slice("rounded-".length).replace(/[[\]]/g, "\\$&")),
].join("|")

export const radiusRestrictedSyntax = classPattern(
  `/(^|[\\s:!])rounded(?!${RADIUS_SIDES}-(${RADIUS_ALLOWED})(?![\\w-]))(?=[\\s-]|$)/`,
  "Use the radius scale (DESIGN.md §3): rounded-inline for marks in text, rounded-control for controls, rounded-surface for cards and popovers, rounded-sheet for dialogs and drawers, rounded-full for round things. Sides take the same names (rounded-l-control)."
)

const BUTTON_CLASS_NAME = "JSXOpeningElement[name.name='Button'] > JSXAttribute[name.name='className']"
const BUTTON_SIZE_CLASS =
  "/(^|\\s)(\\[@media[^\\]\\s]*\\]:|[\\w\\x2f-]+(\\[[^\\]\\s]*\\])?:)*!?(h|w|size|min-h|max-h)-(?!(auto|full|fit)(?![\\w.-]))([\\w.[]|$)/"
const BUTTON_SIZE_MESSAGE =
  "Pick a Button size (xs, sm, md, lg, or icon-xs, icon-sm, icon, icon-lg; DESIGN.md §3) instead of setting its height or width. Every size already has a 44px touch area on coarse pointers."

export const buttonSizeRestrictedSyntax = [
  { selector: `${BUTTON_CLASS_NAME} Literal[value=${BUTTON_SIZE_CLASS}]`, message: BUTTON_SIZE_MESSAGE },
  { selector: `${BUTTON_CLASS_NAME} TemplateElement[value.raw=${BUTTON_SIZE_CLASS}]`, message: BUTTON_SIZE_MESSAGE },
]

export const decorativeStyleRestrictedSyntax = [
  {
    selector: "ImportDeclaration[source.value='lucide-react'] > ImportSpecifier[imported.name=/Sparkle/]",
    message:
      "Sparkle icons are decoration. Name the feature with a specific icon (Bot, Wand, FileText, the action's own icon) or none.",
  },
  ...classPattern(
    "/\\banimate-ping\\b/",
    "animate-ping draws attention without saying anything. Show state with a static icon, label or muted colour."
  ),
  ...classPattern(
    "/(^|[\\s:])blur-(2xl|3xl)\\b/",
    "Large blurs are glow decoration. Use spacing, weight or a border to separate the content instead."
  ),
  ...classPattern(
    "/radial-gradient/",
    "Radial gradients are glow decoration. Use a flat background token (bg-background, bg-muted) instead."
  ),
  ...classPattern(
    "/\\buppercase\\b.*\\btracking-|\\btracking-.*\\buppercase\\b/",
    "Tracked uppercase is an eyebrow label. Use a sentence-case heading or label with weight or muted colour instead."
  ),
  ...[
    "JSXText[value=/[·•]|&(middot|bull);/]:not([value=/•{3,}/])",
    "Literal[value=/[·•]/]:not([value=/•{3,}/]):not(MemberExpression[property.name='repeat'] > Literal.object)",
    "TemplateElement[value.raw=/[·•]/]",
  ].map((selector) => ({
    selector,
    message:
      'Middle dots and bullets between words are decoration. Separate parts with spacing (MetaLine) or a list. A mask ("•".repeat(n), "sk_••••") is allowed.',
  })),
]
