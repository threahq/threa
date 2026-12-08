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
  /**
   * `add` parks the current session and makes this one active, exactly as the
   * interactive stub form and the real OAuth callback do. Without it the only
   * way to hold two accounts in one browser context is the interactive form, so
   * multi-account browser tests would have to bypass the real park/coalesce
   * sequence — the part most worth testing.
   */
  intent: z.literal("add").optional(),
})

const devOrgWorkspaceSchema = z.object({
  domain: z.string().min(1),
  name: z.string().min(1),
  /** Validated by `ensureOrgWorkspace`. */
  people: z.array(z.any()).default([]),
})

interface Dependencies {
  authStubService: StubAuthService
  sessionCookies: SessionCookies
  /**
   * Same collaborator the real OAuth callback uses. The interactive stub
   * login form is the only add-account entry point in local development, so it
   * must run the identical park/coalesce
   * sequence — otherwise `intent=add` silently overwrites the active session
   * and the user can never hold two accounts.
   */
  accountsService: AccountsService
  /** Joins a signed-in user to their email domain's org workspace, as the real callback does. */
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

      // Mirror the real OAuth callback (handlers.ts `callback`). The stub form
      // is served and submitted same-origin, so the forwarded host is ignored
      // and the redirect stays relative.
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
          // A successful add makes the just-authenticated account active. The
          // pre-add state path belongs to the previous (now parked) account;
          // routing there 403s and bounces straight back via the workspace
          // resolve→switchAccount path, silently undoing the add. Land on the
          // workspace picker instead; ?accountAdded=1 lets the app drop its
          // stale last-workspace pointer so it can't redirect into the old account.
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

    /** No product path creates an org workspace yet; browser tests seed one here. */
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
