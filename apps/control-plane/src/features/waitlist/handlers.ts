import type { Request, Response } from "express"
import { z } from "zod/v4"
import { HttpError } from "@threahq/backend-common"
import type { WaitlistService } from "./service"

const signUpSchema = z.object({
  email: z.string().trim().pipe(z.email()),
  source: z
    .string()
    .trim()
    .max(40)
    .regex(/^[\w./-]*$/)
    .optional()
    .catch(undefined),
  hp: z.string().optional(),
})

interface Dependencies {
  waitlistService: WaitlistService
}

export function createWaitlistHandlers({ waitlistService }: Dependencies) {
  return {
    async signUp(req: Request, res: Response) {
      const parsed = signUpSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("A valid email is required", { status: 400, code: "INVALID_EMAIL" })
      }

      if (parsed.data.hp && parsed.data.hp.trim().length > 0) {
        res.json({ ok: true })
        return
      }

      await waitlistService.signUp({
        email: parsed.data.email,
        source: parsed.data.source || null,
      })
      res.json({ ok: true })
    },
  }
}
