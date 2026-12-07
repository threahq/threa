import type { Request, Response } from "express"
import { z } from "zod/v4"
import { HttpError, isValidIanaTimezone } from "@threahq/backend-common"
import { WORKSPACE_TIER_VALUES, workspaceNameSchema } from "@threahq/types"
import type { ControlPlaneWorkspaceService } from "./service"
import type { InvitationShadowService } from "../invitation-shadows"

interface Dependencies {
  workspaceService: ControlPlaneWorkspaceService
  shadowService: InvitationShadowService
}

const createWorkspaceSchema = z.object({
  name: workspaceNameSchema,
  region: z.string().min(1).optional(),
  // The creator's IANA zone, which the region seeds the workspace's billing
  // timezone from. Validated here, not just regionally: a value the region
  // rejects fails the whole provisioning call, leaving the workspace registered
  // in the control plane but never created in its region.
  timezone: z.string().refine(isValidIanaTimezone, { message: "must be a valid IANA timezone identifier" }).optional(),
})

const setTierSchema = z.object({ tier: z.enum(WORKSPACE_TIER_VALUES) }).strict()

const syncIdentitySchema = z.object({ name: workspaceNameSchema, iconKey: z.string().min(1).nullable() }).strict()

export { createWorkspaceSchema }

export function createWorkspaceHandlers({ workspaceService, shadowService }: Dependencies) {
  return {
    async list(req: Request, res: Response) {
      if (!req.workosUserId) {
        throw new HttpError("Not authenticated", { status: 401, code: "NOT_AUTHENTICATED" })
      }

      const email = req.authUser?.email
      const [workspaces, pendingInvitations, canCreateWorkspace] = await Promise.all([
        workspaceService.listForUser(req.workosUserId),
        email ? shadowService.listPendingForEmail(email) : [],
        // A failed eligibility lookup (logged by the WorkOS client) offers the form rather than
        // telling an eligible account it needs an invite; `create` enforces the real check.
        email ? workspaceService.canCreate(email).catch(() => true) : false,
      ])
      res.json({ workspaces, pendingInvitations, canCreateWorkspace })
    },

    async create(req: Request, res: Response) {
      if (!req.workosUserId || !req.authUser) {
        throw new HttpError("Not authenticated", { status: 401, code: "NOT_AUTHENTICATED" })
      }

      const parsed = createWorkspaceSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }

      const workspace = await workspaceService.create({
        name: parsed.data.name,
        region: parsed.data.region,
        timezone: parsed.data.timezone,
        workosUserId: req.workosUserId,
        authUser: req.authUser,
      })

      res.status(201).json({ workspace })
    },

    async setTier(req: Request, res: Response) {
      const id = req.params.id
      if (!id) {
        throw new HttpError("Missing workspace id", { status: 400, code: "VALIDATION_ERROR" })
      }
      const parsed = setTierSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }
      res.json({ tier: await workspaceService.setTier(id, parsed.data.tier) })
    },

    async listRegions(_req: Request, res: Response) {
      res.json({ regions: workspaceService.listRegions() })
    },

    async getRegion(req: Request, res: Response) {
      const region = await workspaceService.getRegion(req.params.workspaceId)
      if (!region) {
        throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
      }
      res.json({ region })
    },

    /** Region → control plane: the workspace's current name and icon, so replays converge. */
    async syncIdentity(req: Request, res: Response) {
      const parsed = syncIdentitySchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }
      await workspaceService.syncIdentity(req.params.workspaceId, parsed.data)
      res.status(204).send()
    },

    async confirmMembership(req: Request, res: Response) {
      const { workspaceId, workosUserId } = req.params
      if (!workspaceId || !workosUserId) {
        throw new HttpError("Missing workspaceId or workosUserId", { status: 400, code: "VALIDATION_ERROR" })
      }
      const member = await workspaceService.isMember(workspaceId, workosUserId)
      res.json({ member })
    },
  }
}
