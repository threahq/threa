import type { Pool } from "pg"
import { DebouncedOutboxHandler } from "@threahq/backend-common"
import { isOneOfOutboxEventType, isOutboxEventType } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import type { OutboxEvent } from "../../lib/outbox"
import type { ControlPlaneClient } from "../../lib/control-plane-client"
import { UserRepository } from "../workspaces"
import { awaitsWorkosMembership } from "../workspace-authz"
import { InvitationRepository } from "./repository"

export class InvitationShadowSyncHandler extends DebouncedOutboxHandler<OutboxEvent> {
  private readonly controlPlaneClient: ControlPlaneClient
  private readonly region: string

  constructor(db: Pool, controlPlaneClient: ControlPlaneClient, region: string) {
    super(db, { listenerId: "invitation-shadow-sync" })
    this.controlPlaneClient = controlPlaneClient
    this.region = region
  }

  protected async processEvent(event: OutboxEvent): Promise<void> {
    if (
      !isOneOfOutboxEventType(event, [
        "invitation:sent",
        "invitation:link-created",
        "invitation:link-claimed",
        "invitation:accepted",
        "invitation:revoked",
      ])
    ) {
      return
    }

    if (isOutboxEventType(event, "invitation:sent")) {
      const { invitationId, workspaceId, email, role, inviterWorkosUserId } = event.payload
      const invitation = await InvitationRepository.findById(this.db, workspaceId, invitationId)
      if (!invitation) {
        logger.warn({ invitationId }, "Invitation not found for shadow sync, skipping")
        return
      }

      await this.controlPlaneClient.createInvitationShadow({
        id: invitation.id,
        workspaceId,
        region: this.region,
        kind: "email",
        email,
        tokenHash: null,
        roleSlug: role,
        expiresAt: invitation.expiresAt,
        inviterWorkosUserId,
      })
    } else if (isOutboxEventType(event, "invitation:link-created")) {
      const { invitationId, workspaceId, role } = event.payload
      const invitation = await InvitationRepository.findById(this.db, workspaceId, invitationId)
      if (!invitation) {
        logger.warn({ invitationId }, "Link invitation not found for shadow sync, skipping")
        return
      }
      const { tokenHash } = invitation
      if (!tokenHash) throw new Error(`Link invitation ${invitationId} has no token hash for shadow sync`)

      await this.controlPlaneClient.createInvitationShadow({
        id: invitation.id,
        workspaceId,
        region: this.region,
        kind: "link",
        email: null,
        tokenHash,
        roleSlug: role,
        expiresAt: invitation.expiresAt,
        maxUses: invitation.maxUses,
        useCount: invitation.useCount,
        revision: invitation.revision,
        status: invitation.status,
      })
    } else if (isOutboxEventType(event, "invitation:link-claimed")) {
      const { invitationId, workspaceId, parentInvitationId, email, inviterWorkosUserId } = event.payload
      if (!parentInvitationId || parentInvitationId === invitationId) {
        const root = await InvitationRepository.findById(this.db, workspaceId, invitationId)
        if (!root) throw new Error(`Invitation ${invitationId} not found for link-claimed delivery`)
        if (root.kind !== "link" || root.parentLinkId) {
          logger.warn({ invitationId }, "Link claim target is not a root link, skipping")
          return
        }
        await this.controlPlaneClient.notifyInvitationLinkClaimed({
          parentInvitationId: root.id,
          email,
          inviterWorkosUserId,
        })
        return
      }

      const parent = await InvitationRepository.findById(this.db, workspaceId, parentInvitationId)
      if (!parent) throw new Error(`Invitation parent ${parentInvitationId} not found for link-claimed delivery`)
      await this.controlPlaneClient.notifyInvitationLinkClaimed({
        parentInvitationId,
        childInvitationId: invitationId,
        email,
        expiresAt: parent.expiresAt,
        maxUses: parent.maxUses,
        useCount: parent.useCount,
        revision: parent.revision,
        inviterWorkosUserId,
      })
    } else if (isOutboxEventType(event, "invitation:accepted")) {
      const invitation = await InvitationRepository.findById(
        this.db,
        event.payload.workspaceId,
        event.payload.invitationId
      )
      if (!invitation) throw new Error(`Invitation ${event.payload.invitationId} not found for accepted delivery`)
      if (!invitation.acceptedAt) {
        throw new Error(`Invitation ${event.payload.invitationId} is not accepted for accepted delivery`)
      }
      if (!invitation.email || invitation.email.toLowerCase() !== event.payload.email.toLowerCase()) {
        throw new Error(`Invitation ${event.payload.invitationId} email does not match accepted delivery`)
      }
      if (invitation.acceptedWorkosUserId && invitation.acceptedWorkosUserId !== event.payload.workosUserId) {
        throw new Error(`Invitation ${event.payload.invitationId} acceptance identity does not match accepted delivery`)
      }
      if (!(await UserRepository.isMember(this.db, event.payload.workspaceId, event.payload.workosUserId))) {
        logger.warn(
          { invitationId: invitation.id },
          "Member row absent for accepted delivery; delivering on the accepted row's evidence"
        )
      }
      const parentId = invitation.parentLinkId ?? (invitation.kind === "link" ? invitation.id : null)
      const parent = parentId ? await InvitationRepository.findById(this.db, event.payload.workspaceId, parentId) : null
      if (parentId && !parent) throw new Error(`Invitation parent ${parentId} not found for accepted delivery`)
      await this.controlPlaneClient.acknowledgeInvitationAccepted({
        invitationId: invitation.id,
        workspaceId: event.payload.workspaceId,
        email: invitation.email,
        workosUserId: event.payload.workosUserId,
        needsWorkosMembership: await awaitsWorkosMembership(
          this.db,
          event.payload.workspaceId,
          event.payload.workosUserId,
          invitation.role
        ),
        ...(parent
          ? {
              parentInvitationId: parent.id,
              expiresAt: parent.expiresAt,
              maxUses: parent.maxUses,
              useCount: parent.useCount,
              revision: parent.revision,
              status: parent.status,
            }
          : {}),
      })
    } else if (isOutboxEventType(event, "invitation:revoked")) {
      const invitation = await InvitationRepository.findById(
        this.db,
        event.payload.workspaceId,
        event.payload.invitationId
      )
      if (invitation?.kind === "link" && !invitation.parentLinkId) {
        await this.controlPlaneClient.updateInvitationLinkShadow({
          id: invitation.id,
          expiresAt: invitation.expiresAt,
          maxUses: invitation.maxUses,
          useCount: invitation.useCount,
          revision: invitation.revision,
          status: invitation.status,
        })
      } else {
        await this.controlPlaneClient.revokeInvitationShadow(event.payload.invitationId)
      }
    }
  }
}
