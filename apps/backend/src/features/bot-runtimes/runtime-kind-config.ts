import type { BotRuntimeKind } from "@threahq/types"

export type BotRuntimeKindConfig =
  | {
      sessionLinking: "required"
      missingSessionLinkNotice: (botName: string) => string
    }
  | { sessionLinking: "optional" }
  | { sessionLinking: "none" }

const BOT_RUNTIME_KIND_CONFIGS: Record<BotRuntimeKind, BotRuntimeKindConfig> = {
  "pi-local": {
    sessionLinking: "required",
    missingSessionLinkNotice: (botName) =>
      `**${botName} is not linked to this scratchpad.** Run \`/remote-control\` in Pi to link a session.`,
  },
  hermes: {
    sessionLinking: "required",
    missingSessionLinkNotice: (botName) =>
      `**${botName} is not linked to this scratchpad.** Start the Hermes connector (\`threa-hermes\`), then send your message again.`,
  },
  openclaw: { sessionLinking: "none" },
  "claude-code-channel": {
    sessionLinking: "required",
    missingSessionLinkNotice: (botName) =>
      `**${botName} is not linked to this scratchpad.** Start Claude Code with the Threa channel (\`claude --channels …\`) to link a session.`,
  },
  t3code: {
    sessionLinking: "required",
    missingSessionLinkNotice: (botName) =>
      `**${botName} is not linked to this scratchpad.** Start the T3 Code connector (\`threa-t3code\`) to link a session.`,
  },
  custom: { sessionLinking: "optional" },
}

export function resolveRuntimeKindConfig(kind: BotRuntimeKind | null): BotRuntimeKindConfig {
  return BOT_RUNTIME_KIND_CONFIGS[kind ?? "pi-local"]
}
