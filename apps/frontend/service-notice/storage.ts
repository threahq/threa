import type { R2Bucket } from "@cloudflare/workers-types"
import {
  applyServiceNoticeUpdate,
  isStrongETag,
  parseServiceNotice,
  SERVICE_NOTICE_VERSION_HEADER,
  type ServiceNotice,
  type ServiceNoticeUpdate,
} from "./contract"

const NOTICE_KEY = "service-status.json"

export interface NoticeStorageEnv {
  SERVICE_NOTICES?: Pick<R2Bucket, "get" | "put">
}

export function noticeJson(body: object, status = 200, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } })
}

function unavailable(): Response {
  return noticeJson({ error: "Service notice storage unavailable." }, 503)
}

async function readStoredNotice(bucket: NoticeStorageEnv["SERVICE_NOTICES"]) {
  const object = await bucket?.get(NOTICE_KEY)
  if (!object || !isStrongETag(object.httpEtag)) return
  const body: unknown = await object.json()
  if (typeof body !== "object" || body === null || Array.isArray(body)) return
  const { version, ...data } = body as Record<string, unknown>
  if (version !== undefined && typeof version !== "string") return
  const notice = parseServiceNotice(data)
  if (notice) return { notice, etag: object.httpEtag }
}

function noticeResponse(notice: ServiceNotice, etag: string): Response {
  return noticeJson(notice, 200, { [SERVICE_NOTICE_VERSION_HEADER]: etag })
}

export async function readServiceNotice(env: NoticeStorageEnv): Promise<Response> {
  try {
    const stored = await readStoredNotice(env.SERVICE_NOTICES)
    return stored ? noticeResponse(stored.notice, stored.etag) : unavailable()
  } catch {
    return unavailable()
  }
}

function conflict(): Response {
  return noticeJson({ error: "The service notices changed. Reload the current notices." }, 412)
}

export async function writeServiceNotice(
  env: NoticeStorageEnv,
  update: ServiceNoticeUpdate,
  etag: string
): Promise<Response> {
  try {
    const bucket = env.SERVICE_NOTICES
    if (!bucket) return unavailable()
    const stored = await readStoredNotice(bucket)
    if (!stored) return unavailable()
    if (stored.etag !== etag) return conflict()

    const notice = applyServiceNoticeUpdate(stored.notice, update)
    const object = await bucket.put(NOTICE_KEY, JSON.stringify({ ...notice, version: crypto.randomUUID() }), {
      onlyIf: { etagMatches: etag.slice(1, -1) },
    })
    if (!object) return conflict()
    if (!isStrongETag(object.httpEtag)) return unavailable()
    return noticeResponse(notice, object.httpEtag)
  } catch {
    return unavailable()
  }
}
