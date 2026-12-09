import type { APIRoute } from "astro"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const GET: APIRoute = () => {
  const specPath = fileURLToPath(new URL("../../../../docs/public-api/openapi.json", import.meta.url))
  const json = readFileSync(specPath, "utf8")
  return new Response(json, {
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}
