import type { Pool } from "pg"
import { DebouncedOutboxHandler } from "@threahq/backend-common"
import { isOutboxEventType, type OutboxEvent } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import type { ControlPlaneClient } from "../../lib/control-plane-client"
import { WorkspaceRepository } from "./repository"

/**
 * Mirrors a rename or icon change into the control-plane registry, which serves the workspace list
 * and what other workspaces see. Pushes the name and icon read now, not the event's, so retries and
 * out-of-order replays all converge on the latest state.
 */
export class WorkspaceIdentitySyncHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly controlPlaneClient: ControlPlaneClient

  constructor(db: Pool, controlPlaneClient: ControlPlaneClient) {
    // Retries for ~28 minutes, so a control-plane deploy or short outage doesn't dead-letter a change.
    // The listenerId predates icons and is the persisted cursor key; renaming it would replay or skip events.
    super(db, { listenerId: "workspace-name-sync", maxRetries: 12, baseBackoffMs: 2_000 })
    this.controlPlaneClient = controlPlaneClient
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (!isOutboxEventType(event, "workspace:name_updated") && !isOutboxEventType(event, "workspace:icon_updated")) {
      return
    }

    const workspace = await WorkspaceRepository.findById(this.db, event.payload.workspaceId)
    if (!workspace) {
      logger.warn({ workspaceId: event.payload.workspaceId }, "Workspace identity sync skipped: workspace not found")
      return
    }
    await this.controlPlaneClient.syncWorkspaceIdentity(workspace.id, {
      name: workspace.name,
      iconKey: workspace.iconKey,
    })
  }
}
