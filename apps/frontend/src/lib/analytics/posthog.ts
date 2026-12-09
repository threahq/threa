import type { CapturedNetworkRequest, CaptureResult, PostHog, Properties } from "posthog-js"
import { isPushRequestPath } from "@threahq/types"

export type AnalyticsRoot = Pick<PostHog, "init">

export type AnalyticsClient = Pick<
  PostHog,
  | "opt_in_capturing"
  | "opt_out_capturing"
  | "identify"
  | "group"
  | "reset"
  | "captureException"
  | "capture"
  | "startSessionRecording"
  | "stopSessionRecording"
>

const ROUTE_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const URL_KEY = /(?:^|_)(?:url|referrer)$/
const PATH_KEY = /(?:^|_)pathname$/

function sanitizePath(pathname: string): string {
  return pathname
    .split("/")
    .map((segment) => (segment === "" || ROUTE_SEGMENT.test(segment) ? segment : ":id"))
    .join("/")
}

function sanitizeUrl(value: string): string {
  try {
    const url = new URL(value)
    return `${url.origin}${sanitizePath(url.pathname)}`
  } catch {
    return value.includes("/") ? "" : value
  }
}

function sanitizeBag(bag: Properties): Properties {
  const sanitized: Properties = { ...bag }
  for (const [key, value] of Object.entries(sanitized)) {
    if (typeof value !== "string") continue
    const name = key.startsWith("$") ? key.slice(1) : key
    if (URL_KEY.test(name)) sanitized[key] = sanitizeUrl(value)
    else if (PATH_KEY.test(name)) sanitized[key] = sanitizePath(value)
  }
  return sanitized
}

export function sanitizeUrlProperties(event: CaptureResult | null): CaptureResult | null {
  if (!event) return event
  return {
    ...event,
    ...(event.properties && { properties: sanitizeBag(event.properties) }),
    ...(event.$set && { $set: sanitizeBag(event.$set) }),
    ...(event.$set_once && { $set_once: sanitizeBag(event.$set_once) }),
  }
}

const BENIGN_EXCEPTION = /^ResizeObserver loop/

export function dropBenignExceptions(event: CaptureResult | null): CaptureResult | null {
  if (!event || event.event !== "$exception") return event
  const exceptions = event.properties?.$exception_list as Array<{ value?: unknown }> | undefined
  const benign = exceptions?.some(
    (exception) => typeof exception.value === "string" && BENIGN_EXCEPTION.test(exception.value)
  )
  return benign ? null : event
}

function maskNetworkRequest(request: CapturedNetworkRequest): CapturedNetworkRequest | null {
  if (typeof request.name !== "string") return null
  let url: URL
  try {
    url = new URL(request.name, window.location.origin)
  } catch {
    return null
  }
  if (isPushRequestPath(url.pathname)) return null
  const { requestBody: _rb, responseBody: _sb, requestHeaders: _rh, responseHeaders: _sh, ...timing } = request
  return { ...timing, name: sanitizeUrl(url.href) }
}

export function beforeSend(event: CaptureResult | null): CaptureResult | null {
  return sanitizeUrlProperties(dropBenignExceptions(event))
}

export interface StartAnalyticsParams {
  token: string
  host: string
  distinctId: string
  workspaceId: string
}

interface ActiveAnalytics extends StartAnalyticsParams {
  client: AnalyticsClient
}

let active: ActiveAnalytics | null = null

export const ANALYTICS_SCOPE_STORAGE_KEY = "threa-analytics"

function persistScope(scope: Pick<StartAnalyticsParams, "token" | "host" | "distinctId"> | null): void {
  try {
    if (scope) localStorage.setItem(ANALYTICS_SCOPE_STORAGE_KEY, JSON.stringify(scope))
    else localStorage.removeItem(ANALYTICS_SCOPE_STORAGE_KEY)
  } catch {}
}

let consentGeneration = 0

let sdk: Promise<AnalyticsRoot> | null = null

function loadSdk(): Promise<AnalyticsRoot> {
  sdk ??= import("posthog-js").then((module) => module.default)
  return sdk
}

function guard(what: string, action: () => void): void {
  try {
    action()
  } catch (error) {
    console.error(`[Analytics] ${what} failed:`, error)
  }
}

export async function startAnalytics(
  params: StartAnalyticsParams,
  root?: AnalyticsRoot | PromiseLike<AnalyticsRoot>
): Promise<void> {
  if (
    active &&
    active.token === params.token &&
    active.distinctId === params.distinctId &&
    active.workspaceId === params.workspaceId
  ) {
    return
  }

  const started = ++consentGeneration
  const sdkRoot = await (root ?? loadSdk())
  if (started !== consentGeneration) return

  guard("start", () => {
    const client = sdkRoot.init(
      params.token,
      {
        api_host: params.host,
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        disable_session_recording: true,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: "*",
          blockSelector: "img, video, canvas",
          recordBody: false,
          recordHeaders: false,
          maskCapturedNetworkRequestFn: maskNetworkRequest,
        },
        enable_recording_console_log: false,
        capture_exceptions: true,
        persistence: "localStorage+cookie",
        before_send: beforeSend,
      },
      `threa_${params.token}`
    )

    deactivate()
    client.opt_in_capturing()
    client.identify(params.distinctId)
    client.group("workspace", params.workspaceId)

    active = { ...params, client }
    persistScope({ token: params.token, host: params.host, distinctId: params.distinctId })
  })
}

function deactivate(): void {
  if (!active) return
  const { client } = active
  active = null
  guard("stop", () => {
    client.reset()
    client.opt_out_capturing()
  })
}

export function stopAnalytics(): void {
  consentGeneration++
  persistScope(null)
  deactivate()
}

export function setSessionReplay(enabled: boolean): void {
  const current = active
  if (!current) return
  guard("sessionReplay", () => {
    if (enabled) current.client.startSessionRecording()
    else current.client.stopSessionRecording()
  })
}

export function captureException(error: unknown, properties?: Record<string, unknown>): void {
  const current = active
  if (!current) return
  guard("captureException", () => current.client.captureException(error, properties))
}

export function capture(event: string, properties?: Record<string, string>): void {
  const current = active
  if (!current) return
  guard("capture", () => current.client.capture(event, properties))
}
