/**
 * Serves the stand-in GitHub API (`fake-github.ts`) as a Playwright `webServer` entry. The backend reaches it
 * through `GITHUB_API_URL`; the readiness probe is `GET /healthz`.
 */
import { handleFakeGithubRequest } from "./fake-github"

const port = Number(process.env.FAKE_GITHUB_PORT)
if (!port) throw new Error("FAKE_GITHUB_PORT must be set for the fake GitHub server")

const server = Bun.serve({ port, fetch: handleFakeGithubRequest })
console.log(`[fake-github] listening on ${server.url}`)

const shutdown = () => {
  server.stop()
  process.exit(0)
}
process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)
