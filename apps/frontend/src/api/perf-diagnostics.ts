import type { PerformanceCapture } from "@threahq/types"
import { api } from "./client"

export async function sendPerfCapture(workspaceId: string, capture: PerformanceCapture): Promise<{ id: string }> {
  return api.post<{ id: string }>(`/api/workspaces/${workspaceId}/perf-captures`, capture)
}
