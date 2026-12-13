import { z } from "zod"
import type { Request, Response } from "express"
import { HttpError } from "../../lib/errors"
import type { InvitationService } from "./service"
import { InvitationLinkError } from "./service"

const claimLinkSchema = z.object({
  token: z.string().min(1).max(200),
  email: z.string().email(),
})

interface Dependencies {
  invitationService: InvitationService
}

export function createInvitationHandlers({ invitationService }: Dependencies) {
  return {
    async claimLink(req: Request, res: Response) {
      const result = claimLinkSchema.safeParse(req.body)
      if (!result.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }

      try {
        const claimResult = await invitationService.claimLinkByToken(result.data.token, result.data.email)
        res.json({
          ok: true,
          ...(claimResult.invitationId ? { invitationId: claimResult.invitationId } : {}),
          ...(claimResult.alreadyMember ? { alreadyMember: claimResult.alreadyMember } : {}),
        })
      } catch (err) {
        if (err instanceof InvitationLinkError) {
          throw new HttpError(err.code, { status: err.code === "INVITATION_NOT_FOUND" ? 404 : 409, code: err.code })
        }
        throw err
      }
    },
  }
}
