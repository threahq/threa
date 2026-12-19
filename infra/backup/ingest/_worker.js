export default {
  async fetch(request, env) {
    const respond = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } })
    if (request.method !== "PUT") return respond(405)
    const auth = request.headers.get("Authorization") || ""
    if (!/^Bearer [0-9a-f]{64}$/.test(auth)) return respond(401)
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(auth.slice(7)))
    const hex = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, "0")).join("")
    if (hex !== env.UPLOAD_HASH) return respond(403)
    const path = new URL(request.url).pathname
    if (
      !/^\/(?:v1|test)\/\d{8}T\d{6}Z-[a-f0-9]{16}\/(?:complete\.age|(?:railway|control_plane|roles)\.age\.\d{5})$/.test(
        path
      )
    )
      return respond(400)
    const size = Number(request.headers.get("Content-Length"))
    const digest = request.headers.get("X-Content-SHA256") || ""
    if (!request.body || !(size > 0 && size <= 33554432) || !/^[0-9a-f]{64}$/.test(digest)) return respond(400)
    const key = path.slice(1)
    const result = await env.ARCHIVE.put(key, request.body, {
      sha256: digest,
      onlyIf: new Headers({ "If-None-Match": "*" }),
    })
    if (!result) return respond(412)
    return respond(201)
  },
}
