import type { R2Bucket } from "@cloudflare/workers-types"
import { isStrongETag, parseServiceNotice, SERVICE_NOTICE_VERSION_HEADER } from "./contract"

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

export async function readServiceNotice(env: NoticeStorageEnv): Promise<Response> {
  try {
    const object = await env.SERVICE_NOTICES?.get(NOTICE_KEY)
    if (!object || !isStrongETag(object.httpEtag)) return unavailable()
    const body: unknown = await object.json()
    if (typeof body !== "object" || body === null || !("message" in body)) return unavailable()
    const notice = parseServiceNotice({ message: body.message })
    if (!notice || notice.message !== body.message) return unavailable()
    return noticeJson(notice, 200, { [SERVICE_NOTICE_VERSION_HEADER]: object.httpEtag })
  } catch {
    return unavailable()
  }
}

export async function writeServiceNotice(
  env: NoticeStorageEnv,
  notice: { message: string | null },
  etag: string
): Promise<Response> {
  try {
    if (!env.SERVICE_NOTICES) return unavailable()
    const object = await env.SERVICE_NOTICES.put(
      NOTICE_KEY,
      JSON.stringify({ ...notice, version: crypto.randomUUID() }),
      { onlyIf: { etagMatches: etag.slice(1, -1) } }
    )
    if (!object) return noticeJson({ error: "The service notice changed. Reload the current notice." }, 412)
    if (!isStrongETag(object.httpEtag)) return unavailable()
    return noticeJson(notice, 200, { [SERVICE_NOTICE_VERSION_HEADER]: object.httpEtag })
  } catch {
    return unavailable()
  }
}
