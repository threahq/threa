import type { AISpendDenialReason } from "@threahq/types"
import type { SpendAdmissionRequest } from "./ai"

export class AISpendDeniedError extends Error {
  readonly workspaceId: string
  readonly userId: string | undefined
  readonly functionId: string
  readonly reason: AISpendDenialReason

  constructor(request: SpendAdmissionRequest, reason: AISpendDenialReason) {
    super(`AI call "${request.functionId}" denied for workspace ${request.workspaceId}: ${reason}`)
    this.name = "AISpendDeniedError"
    this.workspaceId = request.workspaceId
    this.userId = request.userId
    this.functionId = request.functionId
    this.reason = reason
  }
}
