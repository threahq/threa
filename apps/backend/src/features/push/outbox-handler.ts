import type { Pool } from "pg"
import { DebouncedOutboxHandler, type DebouncedOutboxHandlerConfig } from "@threahq/backend-common"
import type {
  ActivityCreatedOutboxPayload,
  OutboxEvent,
  SavedReminderFiredOutboxPayload,
  E2eRewrapNudgeOutboxPayload,
} from "../../lib/outbox"
import type { PushService } from "./service"
import { logger } from "../../lib/logger"

const HANDLER_CONFIG: DebouncedOutboxHandlerConfig = {
  batchSize: 10,
}

interface PushNotificationHandlerDeps {
  pool: Pool
  pushService: PushService
}

export class PushNotificationHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly pushService: PushService

  constructor(deps: PushNotificationHandlerDeps) {
    super(deps.pool, { listenerId: "push-notifications", ...HANDLER_CONFIG })
    this.pushService = deps.pushService
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (event.eventType === "activity:created") {
      const payload = event.payload as ActivityCreatedOutboxPayload
      if (!payload?.workspaceId || !payload?.targetUserId || !payload?.activity) {
        logger.warn({ eventId: event.id }, "Skipping malformed activity:created payload")
        return
      }
      await this.pushService.planActivityPush(event, payload)
      return
    }

    if (event.eventType === "saved_reminder:fired") {
      const payload = event.payload as SavedReminderFiredOutboxPayload
      if (!payload?.workspaceId || !payload?.targetUserId || !payload?.savedId) {
        logger.warn({ eventId: event.id }, "Skipping malformed saved_reminder:fired payload")
        return
      }
      await this.pushService.planSavedReminderPush(event, payload)
      return
    }

    if (event.eventType === "e2e:rewrap_nudge") {
      const payload = event.payload as E2eRewrapNudgeOutboxPayload
      if (!payload?.workspaceId || !payload?.targetUserId || !payload?.rootStreamId) {
        logger.warn({ eventId: event.id }, "Skipping malformed e2e:rewrap_nudge payload")
        return
      }
      await this.pushService.planRewrapNudgePush(event, payload)
      return
    }
  }
}
