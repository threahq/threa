import { SERVICE_NOTICE_PUBLIC_PATH } from "../service-notice/contract"
import { noticeJson, readServiceNotice, type NoticeStorageEnv } from "../service-notice/storage"

export function onRequest({ request, env }: { request: Request; env: NoticeStorageEnv }): Promise<Response> | Response {
  if (new URL(request.url).pathname !== SERVICE_NOTICE_PUBLIC_PATH) return noticeJson({ error: "Not found." }, 404)
  if (request.method !== "GET") return noticeJson({ error: "Method not allowed." }, 405, { Allow: "GET" })
  return readServiceNotice(env)
}
