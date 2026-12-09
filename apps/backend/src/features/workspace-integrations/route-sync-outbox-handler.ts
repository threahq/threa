import type { Pool } from "pg"
import { WorkspaceIntegrationProviders } from "@threahq/types"
import { DebouncedOutboxHandler } from "@threahq/backend-common"
import { isOneOfOutboxEventType, isOutboxEventType, type OutboxEvent } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import type { ControlPlaneClient } from "../../lib/control-plane-client"

const log = logger.child({ module: "github-route-sync" })

export class GithubRouteSyncHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly controlPlaneClient: ControlPlaneClient | null

  constructor(db: Pool, controlPlaneClient: ControlPlaneClient | null) {
    super(db, { listenerId: "github-route-sync", maxRetries: 12, baseBackoffMs: 2_000 })
    this.controlPlaneClient = controlPlaneClient
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (!isOneOfOutboxEventType(event, ["github_route:register", "github_route:unregister"])) {
      return
    }

    if (!this.controlPlaneClient) {
      log.debug({ eventType: event.eventType }, "Skipping GitHub route sync — no control plane configured")
      return
    }

    if (isOutboxEventType(event, "github_route:register")) {
      const { workspaceId, installationId, region } = event.payload
      await this.controlPlaneClient.registerIntegrationRoute({
        provider: WorkspaceIntegrationProviders.GITHUB,
        externalId: installationId,
        region,
        workspaceId,
      })
    } else {
      const { workspaceId, installationId } = event.payload
      await this.controlPlaneClient.unregisterIntegrationRoute({
        provider: WorkspaceIntegrationProviders.GITHUB,
        externalId: installationId,
        workspaceId,
      })
    }
  }
}
