import type { CloudflareRealtimeConfig } from "../../lib/env"
import { responseTextOrEmpty } from "@threahq/backend-common"
import { logger } from "../../lib/logger"

export interface SessionDescription {
  type: "offer" | "answer"
  sdp: string
}

export interface LocalTrackRequest {
  location: "local"
  trackName: string
  mid: string
}

export interface RemoteTrackRequest {
  location: "remote"
  sessionId: string
  trackName: string
}

export interface TrackResult {
  mid?: string
  trackName?: string
  location?: "local" | "remote"
  sessionId?: string
  errorCode?: string
  errorDescription?: string
}

export interface CreateSessionResult {
  sessionId: string
  sessionDescription?: SessionDescription
}

export interface TracksResult {
  requiresImmediateRenegotiation: boolean
  tracks: TrackResult[]
  sessionDescription?: SessionDescription
}

export interface RenegotiateResult {
  sessionDescription?: SessionDescription
}

export interface CloseTracksResult {
  tracks: TrackResult[]
  sessionDescription?: SessionDescription
}

export interface RealtimeMediaApi {
  createSession(): Promise<CreateSessionResult>
  renegotiateSession(sessionId: string, sdp: SessionDescription): Promise<RenegotiateResult>
  addLocalTracks(
    sessionId: string,
    params: { sdp: SessionDescription; tracks: LocalTrackRequest[] }
  ): Promise<TracksResult>
  pullRemoteTracks(sessionId: string, params: { tracks: RemoteTrackRequest[] }): Promise<TracksResult>
  closeTracks(
    sessionId: string,
    params: { mids: string[]; force?: boolean; sdp?: SessionDescription }
  ): Promise<CloseTracksResult>
  closeSession(sessionId: string): Promise<void>
}

export class CloudflareRealtimeError extends Error {
  readonly status: number
  readonly code: string
  readonly cfErrorCode?: string
  readonly cfErrorDescription?: string

  constructor(
    message: string,
    params: { status: number; code: string; cfErrorCode?: string; cfErrorDescription?: string }
  ) {
    super(message)
    this.name = "CloudflareRealtimeError"
    this.status = params.status
    this.code = params.code
    this.cfErrorCode = params.cfErrorCode
    this.cfErrorDescription = params.cfErrorDescription
  }
}

const DEFAULT_API_BASE = "https://rtc.live.cloudflare.com/v1/apps"
const REQUEST_TIMEOUT_MS = 8_000

export class CloudflareRealtimeApi implements RealtimeMediaApi {
  private readonly appId: string
  private readonly appSecret: string
  private readonly apiBase: string

  constructor(config: CloudflareRealtimeConfig) {
    if (!config.appId || !config.appSecret) {
      throw new Error("CloudflareRealtimeApi requires a CF Realtime app id and secret")
    }
    this.appId = config.appId
    this.appSecret = config.appSecret
    this.apiBase = (config.apiBase ?? DEFAULT_API_BASE).replace(/\/$/, "")
  }

  async createSession(): Promise<CreateSessionResult> {
    const body = await this.request<{
      sessionId?: string
      sessionDescription?: SessionDescription
      errorCode?: string
      errorDescription?: string
    }>("POST", `/${this.appId}/sessions/new`, undefined)
    if (!body.sessionId) {
      throw new CloudflareRealtimeError("CF session create returned no sessionId", {
        status: 502,
        code: "CF_SESSION_CREATE_FAILED",
        cfErrorCode: body.errorCode,
        cfErrorDescription: body.errorDescription,
      })
    }
    return { sessionId: body.sessionId, sessionDescription: body.sessionDescription }
  }

  async renegotiateSession(sessionId: string, sdp: SessionDescription): Promise<RenegotiateResult> {
    const body = await this.request<{ sessionDescription?: SessionDescription }>(
      "PUT",
      `/${this.appId}/sessions/${encodeURIComponent(sessionId)}/renegotiate`,
      { sessionDescription: sdp }
    )
    return { sessionDescription: body.sessionDescription }
  }

  async addLocalTracks(
    sessionId: string,
    params: { sdp: SessionDescription; tracks: LocalTrackRequest[] }
  ): Promise<TracksResult> {
    const body = await this.request<{
      requiresImmediateRenegotiation?: boolean
      tracks?: TrackResult[]
      sessionDescription?: SessionDescription
    }>("POST", `/${this.appId}/sessions/${encodeURIComponent(sessionId)}/tracks/new`, {
      sessionDescription: params.sdp,
      tracks: params.tracks,
    })
    return {
      requiresImmediateRenegotiation: body.requiresImmediateRenegotiation ?? false,
      tracks: body.tracks ?? [],
      sessionDescription: body.sessionDescription,
    }
  }

  async pullRemoteTracks(sessionId: string, params: { tracks: RemoteTrackRequest[] }): Promise<TracksResult> {
    const body = await this.request<{
      requiresImmediateRenegotiation?: boolean
      tracks?: TrackResult[]
      sessionDescription?: SessionDescription
    }>("POST", `/${this.appId}/sessions/${encodeURIComponent(sessionId)}/tracks/new`, {
      tracks: params.tracks,
    })
    return {
      requiresImmediateRenegotiation: body.requiresImmediateRenegotiation ?? false,
      tracks: body.tracks ?? [],
      sessionDescription: body.sessionDescription,
    }
  }

  async closeTracks(
    sessionId: string,
    params: { mids: string[]; force?: boolean; sdp?: SessionDescription }
  ): Promise<CloseTracksResult> {
    const body = await this.request<{ tracks?: TrackResult[]; sessionDescription?: SessionDescription }>(
      "PUT",
      `/${this.appId}/sessions/${encodeURIComponent(sessionId)}/tracks/close`,
      {
        tracks: params.mids.map((mid) => ({ mid })),
        force: params.force ?? false,
        ...(params.sdp ? { sessionDescription: params.sdp } : {}),
      }
    )
    return { tracks: body.tracks ?? [], sessionDescription: body.sessionDescription }
  }

  async closeSession(sessionId: string): Promise<void> {
    let state: { tracks?: Array<{ mid?: string | null }> }
    try {
      state = await this.request<{ tracks?: Array<{ mid?: string | null }> }>(
        "GET",
        `/${this.appId}/sessions/${encodeURIComponent(sessionId)}`,
        undefined
      )
    } catch (err) {
      logger.info({ err, sessionId }, "CF session state unreadable, treating the session as already gone")
      return
    }
    const mids = (state.tracks ?? []).map((t) => t.mid).filter((mid): mid is string => !!mid)
    if (mids.length === 0) return
    await this.request("PUT", `/${this.appId}/sessions/${encodeURIComponent(sessionId)}/tracks/close`, {
      tracks: mids.map((mid) => ({ mid })),
      force: true,
    })
  }

  private async request<T>(method: string, path: string, body: unknown): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetch(`${this.apiBase}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.appSecret}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      })
    } catch (err) {
      const timedOut = err instanceof Error && err.name === "AbortError"
      throw new CloudflareRealtimeError(timedOut ? "CF request timed out" : "CF request failed", {
        status: 0,
        code: timedOut ? "CF_TIMEOUT" : "CF_NETWORK_ERROR",
      })
    } finally {
      clearTimeout(timer)
    }

    if (!response.ok) {
      const text = await responseTextOrEmpty(response)
      throw new CloudflareRealtimeError(`CF request failed with ${response.status}`, {
        status: 502,
        code: "CF_HTTP_ERROR",
        cfErrorDescription: text.slice(0, 500) || undefined,
      })
    }

    return (await response.json()) as T
  }
}
