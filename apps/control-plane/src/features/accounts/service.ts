import type { Response } from "express"
import {
  HttpError,
  MAX_ACCOUNTS,
  MAX_ALT_SLOTS,
  displayNameFromWorkos,
  pickSealed,
  type AuthService,
  type SessionCookies,
} from "@threahq/backend-common"

export interface AccountSummary {
  id: string
  email: string
  name: string
  state: "active" | "parked" | "stale"
}

interface ActiveUser {
  id: string
  email: string
  firstName: string | null
  lastName: string | null
}

interface ResolvedAlt {
  slot: number
  sealed: string
  ok: boolean
  user?: { id: string; email: string; firstName: string | null; lastName: string | null }
}

interface MembershipChecker {
  isMember(workspaceId: string, workosUserId: string): Promise<boolean>
}

interface Dependencies {
  authService: AuthService
  sessionCookies: SessionCookies
  membership: MembershipChecker
}

const STALE_ID_RE = /^stale:alt_(\d+)$/

export class AccountsService {
  private authService: AuthService
  private sessionCookies: SessionCookies
  private membership: MembershipChecker

  constructor({ authService, sessionCookies, membership }: Dependencies) {
    this.authService = authService
    this.sessionCookies = sessionCookies
    this.membership = membership
  }

  private async resolveAlts(res: Response, cookies: Record<string, string>): Promise<ResolvedAlt[]> {
    const alts = this.sessionCookies.readAlts(cookies)
    const auths = await Promise.all(alts.map((a) => this.authService.authenticateSession(a.sealed)))
    return alts.map((a, i) => {
      const r = auths[i]
      if (!r.success || !r.user) {
        return { slot: a.slot, sealed: a.sealed, ok: false }
      }
      const sealed = pickSealed(r, a.sealed)
      if (sealed !== a.sealed) {
        this.sessionCookies.setAlt(res, a.slot, sealed)
      }
      return { slot: a.slot, sealed, ok: true, user: r.user }
    })
  }

  async addAndParkActive(
    res: Response,
    cookies: Record<string, string>,
    prevActiveSealed: string | undefined,
    newSealed: string,
    newUserId: string
  ): Promise<{ ok: true } | { ok: false; code: "MAX_ACCOUNTS_REACHED" }> {
    if (!prevActiveSealed) {
      this.sessionCookies.set(res, newSealed)
      return { ok: true }
    }

    const prevAuth = await this.authService.authenticateSession(prevActiveSealed)
    if (!prevAuth.success || !prevAuth.user || prevAuth.user.id === newUserId) {
      this.sessionCookies.set(res, newSealed)
      return { ok: true }
    }

    const prevSealedToPark = pickSealed(prevAuth, prevActiveSealed)

    const alts = await this.resolveAlts(res, cookies)
    const validAlts = alts.filter((a) => a.ok && a.user)

    const existing = validAlts.find((a) => a.user?.id === newUserId)
    if (existing) {
      this.sessionCookies.set(res, newSealed)
      this.sessionCookies.setAlt(res, existing.slot, prevSealedToPark)
      for (const a of validAlts) {
        if (a.slot !== existing.slot && a.user?.id === newUserId) {
          this.sessionCookies.clearAlt(res, a.slot)
        }
      }
      return { ok: true }
    }

    const occupied = new Set(validAlts.map((a) => a.slot))
    let freeSlot = -1
    for (let s = 0; s < MAX_ALT_SLOTS; s++) {
      if (!occupied.has(s)) {
        freeSlot = s
        break
      }
    }
    if (freeSlot === -1) {
      return { ok: false, code: "MAX_ACCOUNTS_REACHED" }
    }

    this.sessionCookies.setAlt(res, freeSlot, prevSealedToPark)
    this.sessionCookies.set(res, newSealed)
    return { ok: true }
  }

  async list(
    res: Response,
    cookies: Record<string, string>,
    activeUser: ActiveUser
  ): Promise<{ accounts: AccountSummary[]; maxAccounts: number }> {
    const accounts: AccountSummary[] = [
      {
        id: activeUser.id,
        email: activeUser.email,
        name: displayNameFromWorkos(activeUser),
        state: "active",
      },
    ]

    const seen = new Set<string>([activeUser.id])
    for (const alt of await this.resolveAlts(res, cookies)) {
      if (alt.ok && alt.user) {
        if (seen.has(alt.user.id)) continue
        seen.add(alt.user.id)
        accounts.push({
          id: alt.user.id,
          email: alt.user.email,
          name: displayNameFromWorkos(alt.user),
          state: "parked",
        })
      } else {
        accounts.push({ id: `stale:alt_${alt.slot}`, email: "", name: "", state: "stale" })
      }
    }

    return { accounts, maxAccounts: MAX_ACCOUNTS }
  }

  async resolve(
    res: Response,
    cookies: Record<string, string>,
    activeUser: ActiveUser,
    q: { userId?: string; workspaceId?: string }
  ): Promise<{ ownerUserId: string }> {
    const alts = await this.resolveAlts(res, cookies)
    const seen = new Set<string>()
    const signedInIds: string[] = []
    for (const id of [activeUser.id, ...alts.flatMap((a) => (a.ok && a.user ? [a.user.id] : []))]) {
      if (seen.has(id)) continue
      seen.add(id)
      signedInIds.push(id)
    }

    if (q.userId) {
      if (!signedInIds.includes(q.userId)) {
        throw new HttpError("Account not signed in on this browser", {
          status: 404,
          code: "ACCOUNT_NOT_SIGNED_IN",
        })
      }
      if (q.workspaceId && !(await this.membership.isMember(q.workspaceId, q.userId))) {
        throw new HttpError("Account can no longer access this workspace", {
          status: 404,
          code: "WORKSPACE_NOT_RESOLVABLE",
        })
      }
      return { ownerUserId: q.userId }
    }

    const wid = q.workspaceId!
    const flags = await Promise.all(signedInIds.map((id) => this.membership.isMember(wid, id)))
    const members = signedInIds.filter((_, i) => flags[i])
    if (members.length !== 1) {
      throw new HttpError("No unique signed-in account can access this workspace", {
        status: 404,
        code: "WORKSPACE_NOT_RESOLVABLE",
      })
    }
    return { ownerUserId: members[0] }
  }

  async switch(
    res: Response,
    cookies: Record<string, string>,
    activeSealed: string,
    activeUser: ActiveUser,
    targetUserId: string
  ): Promise<{ activeUserId: string }> {
    if (targetUserId === activeUser.id) {
      throw new HttpError("Account is already active", { status: 409, code: "ALREADY_ACTIVE" })
    }

    const alts = await this.resolveAlts(res, cookies)
    const target = alts.find((a) => a.ok && a.user?.id === targetUserId)
    if (!target || !target.user) {
      throw new HttpError("Account not found", { status: 404, code: "ACCOUNT_NOT_FOUND" })
    }

    this.sessionCookies.set(res, target.sealed)
    this.sessionCookies.setAlt(res, target.slot, activeSealed)
    for (const alt of alts) {
      if (alt.slot === target.slot || !alt.ok || !alt.user) continue
      if (alt.user.id === targetUserId || alt.user.id === activeUser.id) {
        this.sessionCookies.clearAlt(res, alt.slot)
      }
    }

    return { activeUserId: targetUserId }
  }

  async remove(
    res: Response,
    cookies: Record<string, string>,
    activeSealed: string,
    activeUser: ActiveUser,
    targetUserId: string
  ): Promise<{ removedId: string }> {
    const staleMatch = STALE_ID_RE.exec(targetUserId)
    if (staleMatch) {
      const slot = Number(staleMatch[1])
      if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_ALT_SLOTS) {
        throw new HttpError("Account not found", { status: 404, code: "ACCOUNT_NOT_FOUND" })
      }
      this.sessionCookies.clearAlt(res, slot)
      return { removedId: targetUserId }
    }

    const alts = await this.resolveAlts(res, cookies)

    if (targetUserId === activeUser.id) {
      const dups = alts.filter((a) => a.ok && a.user?.id === activeUser.id)
      await Promise.all([
        this.authService.revokeSession(activeSealed),
        ...dups.map((dup) => this.authService.revokeSession(dup.sealed)),
      ])
      this.sessionCookies.clear(res)
      for (const dup of dups) this.sessionCookies.clearAlt(res, dup.slot)

      const promote = alts
        .filter((a) => a.ok && a.user && a.user.id !== activeUser.id)
        .sort((a, b) => a.slot - b.slot)[0]
      if (promote) {
        this.sessionCookies.set(res, promote.sealed)
        this.sessionCookies.clearAlt(res, promote.slot)
      } else {
        for (const alt of alts) this.sessionCookies.clearAlt(res, alt.slot)
      }

      return { removedId: activeUser.id }
    }

    const matches = alts.filter((a) => a.ok && a.user?.id === targetUserId)
    if (matches.length === 0) {
      throw new HttpError("Account not found", { status: 404, code: "ACCOUNT_NOT_FOUND" })
    }
    await Promise.all(matches.map((m) => this.authService.revokeSession(m.sealed)))
    for (const m of matches) this.sessionCookies.clearAlt(res, m.slot)

    return { removedId: targetUserId }
  }

  async removeCurrentAndPromote(
    res: Response,
    cookies: Record<string, string>,
    activeSealed: string | undefined
  ): Promise<boolean> {
    if (!activeSealed) return false
    const auth = await this.authService.authenticateSession(activeSealed)
    if (!auth.success || !auth.user) return false
    const activeUser = auth.user
    const alts = await this.resolveAlts(res, cookies)
    const promotable = alts.some((a) => a.ok && a.user && a.user.id !== activeUser.id)
    if (!promotable) return false
    await this.remove(res, cookies, pickSealed(auth, activeSealed), activeUser, activeUser.id)
    return true
  }
}
