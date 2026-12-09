import type { APIRoute, GetStaticPaths } from "astro"
import { listApiVersions, readApiVersionSpecText } from "../../lib/api-versions"

export const getStaticPaths: GetStaticPaths = () => listApiVersions().map((version) => ({ params: { version } }))

export const GET: APIRoute = ({ params }) => {
  const json = readApiVersionSpecText(params.version!)
  return new Response(json, {
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}
