interface PagesContext {
  request: Request
  next: (input?: Request) => Promise<Response>
}

const MARKDOWN_TYPE = "text/markdown; charset=utf-8"

export const MIRROR_PREFIX = "---\nsource: "

export function wantsMarkdown(accept: string): boolean {
  return accept.split(",").some((entry) => {
    const [type, ...params] = entry.trim().toLowerCase().split(";")
    if (type !== "text/markdown") return false
    const q = params.map((p) => p.replace(/\s/g, "")).find((p) => p.startsWith("q="))
    return q === undefined || Number.parseFloat(q.slice(2)) > 0
  })
}

export function mirrorCandidates(pathname: string): string[] {
  const base = pathname.replace(/\/+$/, "")
  if (base === "") return ["/index.md"]
  if (base.endsWith(".md")) return []
  return [`${base}.md`, `${base}/index.md`]
}

function varyOnAccept(response: Response): Response {
  const out = new Response(response.body, response)
  out.headers.append("Vary", "Accept")
  return out
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, next } = context
  const isRead = request.method === "GET" || request.method === "HEAD"
  if (!isRead || !wantsMarkdown(request.headers.get("accept") ?? "")) {
    return varyOnAccept(await next())
  }

  const url = new URL(request.url)
  for (const candidate of mirrorCandidates(url.pathname)) {
    const mirror = await next(new Request(new URL(candidate, url).href, { method: "GET" }))
    if (!mirror.ok) continue
    const markdown = await mirror.text()
    if (!markdown.startsWith(MIRROR_PREFIX)) continue

    const headers = new Headers(mirror.headers)
    headers.set("Content-Type", MARKDOWN_TYPE)
    headers.set("x-markdown-tokens", String(Math.ceil(markdown.length / 4)))
    headers.set("Vary", "Accept")
    headers.delete("Content-Length")
    headers.delete("ETag")

    return new Response(request.method === "HEAD" ? null : markdown, { status: 200, headers })
  }

  return varyOnAccept(await next())
}
