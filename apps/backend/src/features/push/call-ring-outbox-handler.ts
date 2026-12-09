import type { Pool } from "pg"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import type {
  OutboxEvent,
  CallInvitationCreatedOutboxPayload,
  CallInvitationSettledOutboxPayload,
} from "../../lib/outbox"
import { logger } from "../../lib/logger"
import type { PushService } from "./service"

const HANDLER_CONFIG: DebouncedOutboxHandlerConfig = {
  batchSize: 20,
  debounceMs: 0,
  maxWaitMs: 0,
}

interface CallRingPushHandlerDeps {
  pool: Pool
  pushService: PushService
}

export class CallRingPushHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly pushService: PushService

  constructor(deps: CallRingPushHandlerDeps) {
    super(deps.pool, { listenerId: "call-ring-push", ...HANDLER_CONFIG })
    this.pushService = deps.pushService
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType === "call:invitation_created") {
      const payload = event.payload as CallInvitationCreatedOutboxPayload
      if (!payload?.workspaceId || !payload?.targetUserId || !payload?.attemptId) {
        logger.warn({ eventId: event.id }, "Skipping malformed call:invitation_created payload")
        return
      }
      await this.pushService.deliverCallRing(payload)
      return
    }

    if (event.eventType === "call:invitation_settled") {
      const payload = event.payload as CallInvitationSettledOutboxPayload
      if (!payload?.workspaceId || !payload?.targetUserId || !payload?.attemptId) {
        logger.warn({ eventId: event.id }, "Skipping malformed call:invitation_settled payload")
        return
      }
      await this.pushService.deliverCallRingCancel(payload)
      return
    }
  }
}
