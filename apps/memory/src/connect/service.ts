import type { Pool } from "pg"
import {
  deviceAuthorizationId,
  formatUserCode,
  hashDeviceCode,
  HttpError,
  mintDeviceCode,
  mintUserCode,
  normalizeUserCode,
  USER_CODE_LENGTH,
  withTransaction,
} from "@threahq/backend-common"
import { UserExternalIdentityRepository } from "@threahq/record"
import type { IntegrationPrincipal, KeyService } from "../auth/key-service"
import { IngestUserRepository } from "../auth/keys-repository"
import type { ConnectConfig } from "../config"
import { DeviceAuthorizationRepository } from "./repository"

export const DEVICE_GRANT_TTL_MS = 15 * 60 * 1000
export const DEVICE_GRANT_POLL_INTERVAL_SECONDS = 3
/** RFC 8628 §3.5: each `slow_down` adds five seconds to the interval the device must keep. */
export const SLOW_DOWN_SECONDS = 5
/** The query parameter that carries the link token to the sign-in page. */
export const SIGN_IN_LINK_PARAM = "link"
const USER_CODE_ATTEMPTS = 5

// The link token, browser binding and finish nonce are secrets of the device code's kind: 32 random bytes, stored
// only as their SHA-256.
const mintSecret = mintDeviceCode
const hashSecret = hashDeviceCode

/** RFC 8628 §3.2 device authorization response. */
export interface DeviceAuthorization {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}

/** RFC 8628 §3.5 token response, or one of its error codes. The token is a `mem_pk_` personal key; no refresh token. */
export type DeviceTokenResult =
  | { error: "authorization_pending" | "slow_down" | "access_denied" | "expired_token" | "invalid_grant" }
  | { access_token: string; token_type: "Bearer"; base_url: string; workspace_id: string; user_id: string }

export interface ConfirmedGrant {
  grantId: string
  signInUrl: string
  browserBinding: string
  expiresAt: Date
}

class UserNoLongerEligible extends Error {}

export class ConnectService {
  private readonly pool: Pool
  private readonly keys: KeyService
  private readonly config: ConnectConfig
  private readonly now: () => Date

  constructor(deps: { pool: Pool; keys: KeyService; config: ConnectConfig; now: () => Date }) {
    this.pool = deps.pool
    this.keys = deps.keys
    this.config = deps.config
    this.now = deps.now
  }

  get publicUrl(): string {
    return this.config.publicUrl
  }

  /** Purging expired grants here keeps the table bounded by the grants of the last TTL: rows are only ever added here. */
  async authorize(input: { clientId: string; requestedHost: string | null }): Promise<DeviceAuthorization> {
    const now = this.now()
    await DeviceAuthorizationRepository.purgeExpired(this.pool, now)
    const deviceCode = mintDeviceCode()
    for (let attempt = 0; attempt < USER_CODE_ATTEMPTS; attempt++) {
      const userCode = mintUserCode()
      const inserted = await DeviceAuthorizationRepository.insert(this.pool, {
        id: deviceAuthorizationId(),
        deviceCodeHash: hashDeviceCode(deviceCode),
        userCode,
        clientId: input.clientId,
        requestedHost: input.requestedHost,
        intervalSeconds: DEVICE_GRANT_POLL_INTERVAL_SECONDS,
        expiresAt: new Date(now.getTime() + DEVICE_GRANT_TTL_MS),
        now,
      })
      if (!inserted) continue
      const verificationUri = `${this.config.publicUrl}/connect`
      return {
        device_code: deviceCode,
        user_code: formatUserCode(userCode),
        verification_uri: verificationUri,
        verification_uri_complete: `${verificationUri}?code=${formatUserCode(userCode)}`,
        expires_in: Math.floor(DEVICE_GRANT_TTL_MS / 1000),
        interval: DEVICE_GRANT_POLL_INTERVAL_SECONDS,
      }
    }
    throw new HttpError("Could not allocate a sign-in code", { status: 503, code: "CONNECT_UNAVAILABLE" })
  }

  async confirmable(rawCode: string): Promise<{ userCode: string; requestedHost: string | null } | null> {
    const code = normalizeUserCode(rawCode)
    if (code.length !== USER_CODE_LENGTH) return null
    const grant = await DeviceAuthorizationRepository.findConfirmable(this.pool, code, this.now())
    return grant ? { userCode: formatUserCode(grant.userCode), requestedHost: grant.requestedHost } : null
  }

  /** Binds the grant to this browser and mints the link it takes to the sign-in page; null when the code is not confirmable. */
  async confirm(rawCode: string): Promise<ConfirmedGrant | null> {
    const code = normalizeUserCode(rawCode)
    if (code.length !== USER_CODE_LENGTH) return null
    const linkToken = mintSecret()
    const browserBinding = mintSecret()
    const confirmed = await DeviceAuthorizationRepository.confirm(this.pool, {
      userCode: code,
      linkTokenHash: hashSecret(linkToken),
      browserBindingHash: hashSecret(browserBinding),
      now: this.now(),
    })
    if (!confirmed) return null
    const signInUrl = new URL(this.config.signInUrl)
    signInUrl.searchParams.set(SIGN_IN_LINK_PARAM, linkToken)
    return { grantId: confirmed.id, signInUrl: signInUrl.toString(), browserBinding, expiresAt: confirmed.expiresAt }
  }

  /**
   * An identity integration vouches that the browser holding `linkToken` signed in as this external user of its source.
   * The user is resolved only within the key's workspace and source. Refusing the user denies the grant, so the
   * device's poll ends with `access_denied` instead of running out the TTL.
   */
  async vouch(
    principal: IntegrationPrincipal,
    input: { linkToken: string; externalUserId: string; externalTeamId: string }
  ): Promise<{ finishUrl: string }> {
    const [identity] = await UserExternalIdentityRepository.findByIdentities(this.pool, principal.workspaceId, [
      { provider: principal.source, externalTeamId: input.externalTeamId, externalUserId: input.externalUserId },
    ])
    if (!identity) return this.refuse(input.linkToken)
    const finishNonce = mintSecret()
    const vouched = await DeviceAuthorizationRepository.vouch(this.pool, {
      linkTokenHash: hashSecret(input.linkToken),
      workspaceId: principal.workspaceId,
      userId: identity.userId,
      vouchedByKeyId: principal.keyId,
      finishNonceHash: hashSecret(finishNonce),
      now: this.now(),
    })
    if (vouched) {
      const finishUrl = new URL("/connect/finish", this.config.publicUrl)
      finishUrl.searchParams.set("nonce", finishNonce)
      return { finishUrl: finishUrl.toString() }
    }
    if (!(await IngestUserRepository.isKeyEligible(this.pool, principal.workspaceId, identity.userId))) {
      return this.refuse(input.linkToken)
    }
    throw new HttpError("No sign-in is waiting for that link", { status: 404, code: "NOT_FOUND" })
  }

  private async refuse(linkToken: string): Promise<never> {
    await DeviceAuthorizationRepository.refuse(this.pool, { linkTokenHash: hashSecret(linkToken), now: this.now() })
    throw notEligible()
  }

  /**
   * The grant's id when one of this browser's bindings is the one that confirmed the vouched grant. A browser holding
   * none of them denies it.
   */
  async finish(nonce: string, browserBindings: string[]): Promise<string | null> {
    const finished = await DeviceAuthorizationRepository.finish(this.pool, {
      finishNonceHash: hashSecret(nonce),
      browserBindingHashes: browserBindings.map(hashSecret),
      now: this.now(),
    })
    return finished?.status === "approved" ? finished.id : null
  }

  async token(deviceCode: string, clientId: string): Promise<DeviceTokenResult> {
    const now = this.now()
    const grant = await DeviceAuthorizationRepository.recordPoll(this.pool, {
      deviceCodeHash: hashDeviceCode(deviceCode),
      clientId,
      slowDownSeconds: SLOW_DOWN_SECONDS,
      now,
    })
    // An unknown code, a code redeemed by a different client than the one that asked, and a spent grant all read the
    // same: the grant is not valid (RFC 8628 §3.4 binds the grant to the client).
    if (!grant || grant.status === "claimed") return { error: "invalid_grant" }
    if (grant.status === "denied") return { error: "access_denied" }
    if (grant.expired) return { error: "expired_token" }
    if (grant.early) return { error: "slow_down" }
    if (grant.status !== "approved") return { error: "authorization_pending" }

    const { workspaceId, userId, vouchedByKeyId } = grant
    if (!workspaceId || !userId || !vouchedByKeyId) throw new Error(`Approved grant ${grant.id} has no vouched user`)
    try {
      const accessToken = await withTransaction(this.pool, async (tx) => {
        if (!(await DeviceAuthorizationRepository.claim(tx, grant.id, now))) return null
        const key = await this.keys.mintDeviceKey(tx, {
          workspaceId,
          userId,
          deviceAuthorizationId: grant.id,
          vouchedByKeyId,
        })
        if (!key) throw new UserNoLongerEligible()
        return key
      })
      if (!accessToken) return { error: "invalid_grant" }
      return {
        access_token: accessToken,
        token_type: "Bearer",
        base_url: this.config.publicUrl,
        workspace_id: workspaceId,
        user_id: userId,
      }
    } catch (error) {
      if (!(error instanceof UserNoLongerEligible)) throw error
      await DeviceAuthorizationRepository.deny(this.pool, grant.id)
      return { error: "access_denied" }
    }
  }
}

function notEligible(): HttpError {
  return new HttpError("That user is not ingested, or is a guest, external or deactivated", {
    status: 403,
    code: "USER_NOT_ELIGIBLE",
  })
}
