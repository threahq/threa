import type { APIRoute } from "astro"
import { currentApiSpecText } from "../lib/api-versions"

export const GET: APIRoute = () =>
  new Response(currentApiSpecText, {
    headers: { "content-type": "application/json; charset=utf-8" },
  })
