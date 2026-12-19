import { verifyNoticeAccess, type NoticeAccessEnv } from "../../service-notice/access"
import {
  isStrongETag,
  parseServiceNoticeUpdate,
  SERVICE_NOTICE_MAX_LENGTH,
  SERVICE_NOTICE_OPS_PATH,
  SERVICE_NOTICE_ORIGIN,
} from "../../service-notice/contract"
import { renderNoticePage } from "../../service-notice/page"
import { noticeJson, writeServiceNotice, type NoticeStorageEnv } from "../../service-notice/storage"

export async function onRequest({
  request,
  env,
}: {
  request: Request
  env: NoticeStorageEnv & NoticeAccessEnv
}): Promise<Response> {
  const { origin: requestOrigin, pathname } = new URL(request.url)
  if (requestOrigin !== SERVICE_NOTICE_ORIGIN || pathname !== SERVICE_NOTICE_OPS_PATH) {
    return noticeJson({ error: "Not found." }, 404)
  }
  if (request.method !== "GET" && request.method !== "PUT") {
    return noticeJson({ error: "Method not allowed." }, 405, { Allow: "GET, PUT" })
  }
  if (!(await verifyNoticeAccess(request, env))) return noticeJson({ error: "Access denied." }, 403)
  if (request.method === "GET") return renderNoticePage()

  const origin = request.headers.get("Origin")
  if (origin !== null && origin !== SERVICE_NOTICE_ORIGIN) return noticeJson({ error: "Origin denied." }, 403)

  const etag = request.headers.get("If-Match")
  if (etag === null) return noticeJson({ error: "If-Match is required." }, 428)
  if (!isStrongETag(etag)) return noticeJson({ error: "Provide one strong quoted ETag." }, 400)
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()
  if (contentType !== "application/json") return noticeJson({ error: "Content-Type must be application/json." }, 415)

  const body: unknown = await request.json().catch(() => undefined)
  const notice = parseServiceNoticeUpdate(body)
  if (!notice)
    return noticeJson(
      {
        error: `Provide a single-line message of 1–${SERVICE_NOTICE_MAX_LENGTH} characters or null, and use a supported region if specified.`,
      },
      400
    )
  return writeServiceNotice(env, notice, etag)
}
