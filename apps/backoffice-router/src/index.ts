import { ORIGINAL_HOST_HEADER } from "@threahq/types"

interface Env {
  CONTROL_PLANE_URL: string
  PAGES_PROJECT?: string
}

const API_ROUTE_RE = /^\/api\//
const DEV_AUTH_ROUTE_RE = /^\/test-auth-login\/?$/

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname

    if (path === "/readyz" && request.method === "GET") {
      return new Response("OK", { status: 200 })
    }

    if (API_ROUTE_RE.test(path) || DEV_AUTH_ROUTE_RE.test(path)) {
      try {
        return await proxyRequest(request, env.CONTROL_PLANE_URL)
      } catch {
        return errorResponse(502, "Control plane unavailable")
      }
    }

    if (env.PAGES_PROJECT) {
      return proxyToPages(request, env.PAGES_PROJECT)
    }

    return errorResponse(404, "Not found")
  },
}

async function proxyRequest(request: Request, targetBaseUrl: string): Promise<Response> {
  const url = new URL(request.url)
  const targetUrl = new URL(url.pathname + url.search, targetBaseUrl)

  const headers = new Headers(request.headers)
  headers.set("X-Forwarded-Host", url.host)
  headers.set(ORIGINAL_HOST_HEADER, url.host)
  headers.set("X-Forwarded-Proto", url.protocol.replace(":", ""))

  const clientIp = request.headers.get("CF-Connecting-IP")
  if (clientIp) {
    headers.set("X-Forwarded-For", clientIp)
  } else {
    headers.delete("X-Forwarded-For")
  }

  headers.delete("host")

  return fetch(targetUrl.toString(), {
    method: request.method,
    headers,
    body: request.body,
    redirect: "manual",
  })
}

async function proxyToPages(request: Request, pagesProject: string): Promise<Response> {
  const url = new URL(request.url)
  const pagesUrl = new URL(url.pathname + url.search, `https://${pagesProject}.pages.dev`)
  const response = await fetch(pagesUrl.toString(), {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: "manual",
  })
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, { status })
}
