import { WorkOS } from "@workos-inc/node"
import type { WorkosConfig } from "./types"

const WORKOS_REQUEST_TIMEOUT_MS = 10_000

export function createWorkosClient(config: WorkosConfig): WorkOS {
  return new WorkOS(config.apiKey, { clientId: config.clientId, timeout: WORKOS_REQUEST_TIMEOUT_MS, maxRetries: 0 })
}
