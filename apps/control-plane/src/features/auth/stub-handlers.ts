import type { Request, Response } from "express"
import { z } from "zod/v4"
import {
  HttpError,
  loginPageQuerySchema,
  renderLoginPage,
  validateRequest,
  type SessionCookies,
  type StubAuthService,
} from "@threahq/backend-common"
import { invalidRequest } from "../../lib/validation"
import type { AccountsService } from "../accounts"
import type { ControlPlaneWorkspaceService } from "../workspaces"
import { claimOrgWorkspacesOnSignIn } from "./claim-org-workspaces"
import { parseCallbackState, splitInnerState } from "./callback-state"

const stubLoginSchema = z.object({
  email: z.email(),
  name: z.string().min(1),
  state: z.string().optional(),
})

const devLoginSchema = z.object({
  email: z.email(),
  name: z.string().min(1),
  intent: z.literal("add").optional(),
})

const devOrgWorkspaceSchema = z.object({
  domain: z.string().min(1),
  name: z.string().min(1),
  people: z.array(z.any()).default([]),
})

interface Dependencies {
  authStubService: StubAuthService
  sessionCookies: SessionCookies
  accountsService: AccountsService
  workspaceService: ControlPlaneWorkspaceService
}

export function createAuthStubHandlers({
  authStubService,
  sessionCookies,
  accountsService,
  workspaceService,
}: Dependencies) {
  return {
    async getLoginPage(req: Request, res: Response) {
      const { state } = validateRequest(loginPageQuerySchema, req.query, invalidRequest)
      res.send(renderLoginPage(state))
    },

    async handleLogin(req: Request, res: Response) {
      const parsed = stubLoginSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid login parameters", { status: 400, code: "INVALID_LOGIN" })
      }
      const { email, name, state } = parsed.data
      const result = await authStubService.devLogin({ email, name })

      const { isAdd, innerState } = parseCallbackState(state)
      let redirectPath = splitInnerState(innerState).redirectPath

      if (isAdd) {
        const parked = await accountsService.addAndParkActive(
          res,
          req.cookies,
          sessionCookies.read(req.cookies),
          result.session,
          result.user.id
        )
        if (parked.ok) {
          redirectPath = "/workspaces?accountAdded=1"
        } else {
          redirectPath += `${redirectPath.includes("?") ? "&" : "?"}accountError=${encodeURIComponent(parked.code)}`
        }
      } else {
        sessionCookies.set(res, result.session)
        await claimOrgWorkspacesOnSignIn(workspaceService, result.user)
      }
      res.redirect(redirectPath)
    },

    async handleDevLogin(req: Request, res: Response) {
      const parsed = devLoginSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid login parameters", { status: 400, code: "INVALID_LOGIN" })
      }
      const { email, name, intent } = parsed.data
      const result = await authStubService.devLogin({ email, name })

      if (intent === "add") {
        const parked = await accountsService.addAndParkActive(
          res,
          req.cookies,
          sessionCookies.read(req.cookies),
          result.session,
          result.user.id
        )
        if (!parked.ok) {
          throw new HttpError("Maximum accounts reached", { status: 409, code: parked.code })
        }
        res.json({ user: result.user })
        return
      }

      sessionCookies.set(res, result.session)
      await claimOrgWorkspacesOnSignIn(workspaceService, result.user)
      res.json({ user: result.user })
    },

    async handleDevEnsureOrgWorkspace(req: Request, res: Response) {
      const parsed = devOrgWorkspaceSchema.safeParse(req.body)
      if (!parsed.success) {
        throw new HttpError("Invalid org workspace parameters", { status: 400, code: "INVALID_ORG_WORKSPACE" })
      }
      const [region] = workspaceService.listRegions()
      if (!region) throw new HttpError("No regions available", { status: 500, code: "NO_REGIONS" })
      const result = await workspaceService.ensureOrgWorkspace({
        orgKey: { kind: "email_domain", domain: parsed.data.domain },
        name: parsed.data.name,
        region,
        people: parsed.data.people,
      })
      res.json(result)
    },
  }
}
