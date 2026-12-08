// Derives zz-e2e/dev-e2e.ts from scripts/dev.ts: claimed port block, no backoffice/enclave,
// stub AI, high rate limits. Fails loudly when dev.ts drifts so a later HEAD never runs a half-patched stack.
import fs from "node:fs"
import path from "node:path"

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")
const P = {
  frontend: process.env.E2E_PORT_FRONTEND ?? "20450",
  router: process.env.E2E_PORT_ROUTER ?? "20451",
  backend: process.env.E2E_PORT_BACKEND ?? "20452",
  cp: process.env.E2E_PORT_CP ?? "20476",
  inspector: process.env.E2E_PORT_INSPECTOR ?? "20460",
}
let src = fs.readFileSync(path.join(root, "scripts/dev.ts"), "utf8")

function replaceOnce(from, to, { all = false } = {}) {
  const count = src.split(from).length - 1
  if (count === 0 || (!all && count !== 1)) throw new Error(`patch-dev: expected ${all ? ">=1" : "1"} match, got ${count} for: ${from}`)
  src = src.split(from).join(to)
}
function cut(startMarker, endMarker, replacement = "") {
  const s = src.indexOf(startMarker)
  const e = src.indexOf(endMarker, s + 1)
  if (s < 0 || e < 0) throw new Error(`patch-dev: cut markers not found: ${startMarker} .. ${endMarker}`)
  src = src.slice(0, s) + replacement + src.slice(e)
}

replaceOnce('from "./lib/dev-lifecycle"', 'from "../scripts/lib/dev-lifecycle"')
replaceOnce("    await ensureWorktreeEnv()\n", "", { all: true })
replaceOnce('PORT: "3003",', `PORT: "${P.cp}",`)
replaceOnce('internalUrl: "http://localhost:3002"', `internalUrl: "http://localhost:${P.backend}"`)
replaceOnce('PORT: "3002",', `PORT: "${P.backend}",`)
replaceOnce('CONTROL_PLANE_URL: "http://localhost:3003",', `CONTROL_PLANE_URL: "http://localhost:${P.cp}",`)
replaceOnce(
  '      REGION: "local",\n',
  `      REGION: "local",
      USE_STUB_COMPANION: "true",
      USE_STUB_BOUNDARY_EXTRACTION: "true",
      USE_STUB_AI: "true",
      GLOBAL_RATE_LIMIT_MAX: "10000",
      AUTH_RATE_LIMIT_MAX: "10000",
`
)
replaceOnce(
  '      WORKSPACE_CREATION_SKIP_INVITE: "true",\n',
  `      WORKSPACE_CREATION_SKIP_INVITE: "true",
      GLOBAL_RATE_LIMIT_MAX: "10000",
      AUTH_RATE_LIMIT_MAX: "10000",
`
)
replaceOnce(
  'const routerArgs = ["bunx", "wrangler", "dev", "--port", "3001"]',
  `const routerArgs = [
    "bunx", "wrangler", "dev", "--port", "${P.router}", "--inspector-port", "${P.inspector}",
    "--var", "CONTROL_PLANE_URL:http://localhost:${P.cp}",
    "--var", "INTERNAL_API_KEY:dev-internal-key",
  ]
  if (!remoteOrigin) {
    routerArgs.push("--var", \`REGIONS:\${JSON.stringify({ local: { apiUrl: "http://localhost:${P.backend}", wsUrl: "ws://localhost:${P.backend}" } })}\`)
  }`
)
replaceOnce('apiUrl: "http://localhost:3002", wsUrl: remoteOrigin', `apiUrl: "http://localhost:${P.backend}", wsUrl: remoteOrigin`)
replaceOnce(
  "      VITE_PORT: FRONTEND_PORT,\n",
  `      VITE_PORT: FRONTEND_PORT,
      VITE_BACKEND_PORT: "${P.router}",
      VITE_SOCKET_PORT: "${P.backend}",
`
)
cut("  const backofficeRouterDir", "  const frontend = Bun.spawn")
cut("  const backoffice = Bun.spawn", "  // Foreground Serve removes")
replaceOnce("    router,\n    backofficeRouter,\n    frontend,\n    backoffice,\n    enclaveBuilder,\n    enclave,\n", "    router,\n    frontend,\n")

fs.writeFileSync(path.join(root, "zz-e2e/dev-e2e.ts"), src)
console.log(`dev-e2e.ts written (frontend ${P.frontend}, router ${P.router}, backend ${P.backend}, cp ${P.cp}, inspector ${P.inspector})`)
