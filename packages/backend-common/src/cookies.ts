import type { CookieOptions, Response } from "express"

export const parseCookies = (cookieHeader: string): Record<string, string> => {
  return cookieHeader.split(";").reduce(
    (acc, cookie) => {
      const [key, ...rest] = cookie.trim().split("=")
      const value = rest.join("=")
      if (key && value) {
        acc[key] = decodeURIComponent(value)
      }
      return acc
    },
    {} as Record<string, string>
  )
}

export type SessionCookieOptions = CookieOptions

export interface SessionCookieConfig {
  name: string
  options: SessionCookieOptions
}

const WORST_CASE_SEALED_BYTES = 3072
const PER_COOKIE_OVERHEAD_BYTES = 32
const CONSERVATIVE_COOKIE_HEADER_BUDGET = 13312
export const MAX_ACCOUNTS = 4
export const MAX_ALT_SLOTS = MAX_ACCOUNTS - 1

if ((1 + MAX_ALT_SLOTS) * (WORST_CASE_SEALED_BYTES + PER_COOKIE_OVERHEAD_BYTES) > CONSERVATIVE_COOKIE_HEADER_BUDGET) {
  throw new Error(
    `[backend-common/cookies] MAX_ACCOUNTS=${MAX_ACCOUNTS} exceeds the conservative ` +
      `Cookie-header budget (${CONSERVATIVE_COOKIE_HEADER_BUDGET} B). Re-measure the ` +
      `sealed-session size before raising it.`
  )
}

export function assertSlot(slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_ALT_SLOTS) {
    throw new RangeError(`alt slot out of range: ${slot} (expected 0..${MAX_ALT_SLOTS - 1})`)
  }
}

function clearOptions(options: SessionCookieOptions): SessionCookieOptions {
  const { maxAge: _, ...rest } = options
  return rest
}

function hostOnlyOptions(options: SessionCookieOptions): SessionCookieOptions {
  const { domain: _, ...rest } = options
  return rest
}

const COOKIE_NAME = /^[!#$%&'*+\-.0-9A-Z^_`a-z|~]+$/

export class SessionCookies {
  private readonly config: SessionCookieConfig

  constructor(config: SessionCookieConfig) {
    if (!COOKIE_NAME.test(config.name)) {
      throw new Error(
        `[backend-common/cookies] invalid session cookie name ${JSON.stringify(config.name)}; ` +
          "expected an RFC 6265 token (no whitespace, controls or separators)."
      )
    }
    this.config = config
  }

  get name(): string {
    return this.config.name
  }

  get defaultOptions(): SessionCookieOptions {
    return this.config.options
  }

  read(cookies: Record<string, string>): string | undefined {
    return cookies[this.config.name]
  }

  altName(slot: number): string {
    assertSlot(slot)
    return `${this.config.name}_alt_${slot}`
  }

  set(res: Response, session: string, options: SessionCookieOptions = this.config.options): void {
    this.setNamed(res, this.config.name, session, options)
  }

  clear(res: Response, options: SessionCookieOptions = this.config.options): void {
    this.clearNamed(res, this.config.name, options)
  }

  setAlt(res: Response, slot: number, session: string, options: SessionCookieOptions = this.config.options): void {
    this.setNamed(res, this.altName(slot), session, options)
  }

  clearAlt(res: Response, slot: number, options: SessionCookieOptions = this.config.options): void {
    this.clearNamed(res, this.altName(slot), options)
  }

  readAlts(cookies: Record<string, string>): Array<{ slot: number; sealed: string }> {
    const prefix = `${this.config.name}_alt_`
    const result: Array<{ slot: number; sealed: string }> = []
    for (const [name, value] of Object.entries(cookies)) {
      if (!name.startsWith(prefix) || !value) continue
      const slotStr = name.slice(prefix.length)
      if (!/^\d+$/.test(slotStr)) continue
      const slot = Number(slotStr)
      if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_ALT_SLOTS) continue
      if (name !== this.altName(slot)) continue
      result.push({ slot, sealed: value })
    }
    return result.sort((a, b) => a.slot - b.slot)
  }

  private setNamed(res: Response, name: string, value: string, options: SessionCookieOptions): void {
    if (options.domain) {
      res.clearCookie(name, clearOptions(hostOnlyOptions(options)))
    }
    res.cookie(name, value, options)
  }

  private clearNamed(res: Response, name: string, options: SessionCookieOptions): void {
    res.clearCookie(name, clearOptions(options))
    if (options.domain) {
      res.clearCookie(name, clearOptions(hostOnlyOptions(options)))
    }
  }
}

export function sessionCookieConfigFromEnv(env: NodeJS.ProcessEnv): SessionCookieConfig {
  const name = env.SESSION_COOKIE_NAME
  if (!name) {
    throw new Error(
      "[backend-common/cookies] SESSION_COOKIE_NAME is required for a service that serves sessions " +
        "(production uses 'wos_session')."
    )
  }
  return {
    name,
    options: {
      path: "/",
      httpOnly: true,
      secure: env.NODE_ENV === "production",
      sameSite: "lax" as const,
      maxAge: 60 * 60 * 24 * 30 * 1000,
      ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    },
  }
}
