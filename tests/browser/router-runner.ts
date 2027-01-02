import { convertV4MiniflareOptions, Miniflare } from "miniflare"
import * as path from "path"
import { unstable_getMiniflareWorkerOptions, unstable_readConfig } from "wrangler"

const { ROUTER_PORT, ROUTER_REGIONS, ROUTER_CONTROL_PLANE_URL, ROUTER_INTERNAL_API_KEY } = process.env
if (!ROUTER_PORT || !ROUTER_REGIONS || !ROUTER_CONTROL_PLANE_URL || !ROUTER_INTERNAL_API_KEY) {
  throw new Error("The browser workspace router needs its port, regions, control-plane URL and internal key")
}

const configPath = path.resolve("apps/workspace-router/wrangler.toml")
const config = unstable_readConfig({ config: configPath })
if (!config.main) throw new Error(`${configPath} has no entry point`)

const build = await Bun.build({ entrypoints: [config.main], format: "esm" })
const { workerOptions } = unstable_getMiniflareWorkerOptions(config)

const router = new Miniflare(
  convertV4MiniflareOptions({
    ...workerOptions,
    bindings: {
      ...workerOptions.bindings,
      REGIONS: ROUTER_REGIONS,
      CONTROL_PLANE_URL: ROUTER_CONTROL_PLANE_URL,
      INTERNAL_API_KEY: ROUTER_INTERNAL_API_KEY,
    },
    modules: [{ type: "ESModule", path: "index.mjs", contents: await build.outputs[0].text() }],
    host: "0.0.0.0",
    port: Number(ROUTER_PORT),
  })
)
await router.ready
console.log(`[workspace-router] listening on http://localhost:${ROUTER_PORT}`)

const shutdown = async () => {
  await router.dispose()
  process.exit(0)
}
process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)
