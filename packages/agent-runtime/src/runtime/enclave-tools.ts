import { AgentToolNames, isToolAllowedByPolicy, type ToolPrivacyPolicy } from "@threahq/types"

export const ENCLAVE_TOOL_NAMES = [
  AgentToolNames.WEB_SEARCH,
  AgentToolNames.READ_URL,
  AgentToolNames.GENERAL_RESEARCH,
  AgentToolNames.READ_ATTACHMENT,
  AgentToolNames.SEND_MESSAGE,
] as const

export type EnclaveToolName = (typeof ENCLAVE_TOOL_NAMES)[number]

const ENCLAVE_LOCAL_TOOLS: ReadonlySet<EnclaveToolName> = new Set([
  AgentToolNames.READ_ATTACHMENT,
  AgentToolNames.SEND_MESSAGE,
])

export function enclaveToolNamesForPolicy(policy: ToolPrivacyPolicy | undefined): EnclaveToolName[] {
  return ENCLAVE_TOOL_NAMES.filter((name) => ENCLAVE_LOCAL_TOOLS.has(name) || isToolAllowedByPolicy(policy, name))
}
