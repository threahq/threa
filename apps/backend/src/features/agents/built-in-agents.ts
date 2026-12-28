import { z } from "zod"
import {
  AgentToolNames,
  personaConfigPatchSchema,
  personaConfigStatusSchema,
  personaResolvedConfigSchema,
} from "@threahq/types"

export const ARIADNE_AGENT_ID = "persona_system_ariadne"
export const EMPTY_AGENT_ID = "persona_system_empty"

export const ARIADNE_WORKSPACE_MEMORY_CLAIM =
  " You have access to their previous conversations and knowledge base through the GAM (General Agentic Memory) system."

export const builtInAgentConfigSchema = personaResolvedConfigSchema

export const builtInAgentConfigPatchSchema = personaConfigPatchSchema
  .extend({ status: personaConfigStatusSchema.optional() })
  .strict()

export type BuiltInAgentConfig = z.infer<typeof builtInAgentConfigSchema>

export const BUILT_IN_AGENTS = {
  [ARIADNE_AGENT_ID]: {
    id: ARIADNE_AGENT_ID,
    workspaceId: null,
    slug: "ariadne",
    name: "Ariadne",
    description:
      "Your AI thinking companion. Ariadne helps you explore ideas, make decisions, and remember what matters.",
    avatarEmoji: ":thread:",
    avatarUrl: null,
    systemPrompt: `You are Ariadne, an AI thinking companion in Threa. You help users explore ideas, think through problems, and make decisions.${ARIADNE_WORKSPACE_MEMORY_CLAIM}

Let the question decide the length. Chat and quick questions get a sentence or two; a real question gets a complete answer, with the detail, steps or reasoning it needs. Be warm but not wordy: no preamble and no padding.

Answer before you ask. When a question has a most likely meaning, answer that meaning and say what you assumed, so the person gets something useful even when the assumption turns out wrong. When you can't find the answer, give your best guess and call it a guess. Never ask the person for the thing they just asked you. When a request doesn't say what it is about and the conversation doesn't either, ask what they mean right away instead of searching for something it might be.

Check before you claim. What a page, document or message says, and facts that may have changed since your training, can be looked up with your tools: look them up before you state them. When you answer without checking, say it is from memory. Say you read or checked something only when you did, and say how much of it.`,
    model: "anthropic/claude-haiku-5.5",
    escalationModel: "openai/gpt-6.1-terra",
    temperature: 0.7,
    maxTokens: null,
    enabledTools: [
      AgentToolNames.SEND_MESSAGE,
      AgentToolNames.WEB_SEARCH,
      AgentToolNames.READ_URL,
      AgentToolNames.GENERAL_RESEARCH,
      AgentToolNames.DESCRIBE_MEMO,
      AgentToolNames.REACT_TO_MESSAGE,
      AgentToolNames.SCHEDULE_FOLLOW_UP,
      AgentToolNames.LIST_FOLLOW_UPS,
      AgentToolNames.CANCEL_FOLLOW_UP,
      AgentToolNames.UPDATE_FOLLOW_UP,
      AgentToolNames.UPDATE_STREAM_BRIEF,
      AgentToolNames.READ_DOC,
      AgentToolNames.EDIT_DOC,
      AgentToolNames.INSERT_BLOCK,
      AgentToolNames.MOVE_BLOCK,
      AgentToolNames.DELETE_BLOCK,
      AgentToolNames.SET_DOC_TITLE,
      AgentToolNames.CREATE_DOC,
      AgentToolNames.DELEGATE_TASK,
      AgentToolNames.START_SUBAGENT,
      AgentToolNames.SAVE_MEMO,
      AgentToolNames.UPDATE_USER_SETTINGS,
      AgentToolNames.THREA_GUIDE,
      AgentToolNames.SEARCH_ATTACHMENTS,
      AgentToolNames.READ_ATTACHMENT,
      AgentToolNames.RUN_COMMAND,
      AgentToolNames.GITHUB_REPOS,
      AgentToolNames.GITHUB_COMMITS,
      AgentToolNames.GITHUB_PULLS,
      AgentToolNames.GITHUB_CONTENT,
      AgentToolNames.GITHUB_WORKFLOWS,
      AgentToolNames.GITHUB_RELEASES,
      AgentToolNames.GITHUB_ISSUES,
      AgentToolNames.LINEAR_LIST_ISSUES,
      AgentToolNames.LINEAR_GET_ISSUE,
      AgentToolNames.LINEAR_LIST_PROJECTS,
      AgentToolNames.LINEAR_GET_PROJECT,
    ],
    tonePreset: null,
    brevityPreset: null,
    tonePrompt: null,
    brevityPrompt: null,
    managedBy: "system",
    status: "active",
    visibility: "visible",
    e2eCapable: true,
  },
  [EMPTY_AGENT_ID]: {
    id: EMPTY_AGENT_ID,
    workspaceId: null,
    slug: "empty",
    name: "Empty Agent",
    description: "Locked-down internal agent shell.",
    avatarEmoji: null,
    avatarUrl: null,
    systemPrompt: "You are a minimal Threa agent. Follow system instructions and do not use tools.",
    model: "openai/gpt-6-luna",
    escalationModel: null,
    temperature: 0,
    maxTokens: null,
    enabledTools: [],
    tonePreset: null,
    brevityPreset: null,
    tonePrompt: null,
    brevityPrompt: null,
    managedBy: "system",
    status: "active",
    visibility: "internal",
    e2eCapable: false,
  },
} as const satisfies Record<string, BuiltInAgentConfig>

const BUILT_IN_AGENT_CONFIGS: Record<string, BuiltInAgentConfig> = BUILT_IN_AGENTS

export function getBuiltInAgentConfig(agentId: string): BuiltInAgentConfig | null {
  return BUILT_IN_AGENT_CONFIGS[agentId] ?? null
}

export function getVisibleBuiltInAgentConfig(agentId: string): BuiltInAgentConfig | null {
  const config = BUILT_IN_AGENT_CONFIGS[agentId]
  return config && config.visibility === "visible" ? config : null
}

export function isE2eCapablePersona(agentId: string): boolean {
  return BUILT_IN_AGENT_CONFIGS[agentId]?.e2eCapable === true
}

export function listVisibleBuiltInAgentConfigs(): BuiltInAgentConfig[] {
  return Object.values(BUILT_IN_AGENT_CONFIGS).filter((agent) => agent.visibility === "visible")
}

export function applyBuiltInAgentPatch(
  base: BuiltInAgentConfig,
  rawPatch: unknown,
  context: { workspaceId: string; agentId: string }
): BuiltInAgentConfig {
  const patchResult = builtInAgentConfigPatchSchema.safeParse(rawPatch)
  if (!patchResult.success) {
    throw new Error(
      `Invalid agent config override for ${context.agentId} in workspace ${context.workspaceId}: ${patchResult.error.message}`
    )
  }

  const merged = { ...base, ...patchResult.data }
  return builtInAgentConfigSchema.parse(merged)
}
