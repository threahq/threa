import http from "node:http"
import https from "node:https"
import { pipeline } from "node:stream"

export interface BrokerOptions {
  token: string
  workspaceId: string
  upstream: string
  port: number
}

export const BROKER_PORT = 7171

const REQUEST_HEADERS = ["content-type", "content-length", "accept"]
const RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-disposition",
  "cache-control",
  "retry-after",
  "x-content-type-options",
]

const UNSAFE_PATH = /(^|\/)\.\.?(\/|\?|$)|%2e|\\|#/i

function pick(headers: http.IncomingHttpHeaders, names: string[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const name of names) {
    const value = headers[name]
    if (value !== undefined) out[name] = value
  }
  return out
}

export function startBroker(options: BrokerOptions): http.Server {
  const prefix = `/api/v1/workspaces/${options.workspaceId}/`
  const socketPath = options.upstream.startsWith("unix:") ? options.upstream.slice("unix:".length) : null
  const origin = socketPath ? null : new URL(options.upstream)
  const transport = origin?.protocol === "http:" ? http : https

  const server = http.createServer((req, res) => {
    const path = req.url ?? ""
    if (!path.startsWith(prefix) || UNSAFE_PATH.test(path)) {
      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Not found", code: "NOT_FOUND" }))
      req.resume()
      return
    }
    const headers = { ...pick(req.headers, REQUEST_HEADERS), authorization: `Bearer ${options.token}` }
    const upstreamRequest = socketPath
      ? http.request({ socketPath, path, method: req.method, headers: { ...headers, host: "localhost" } })
      : transport.request({
          protocol: origin!.protocol,
          hostname: origin!.hostname,
          port: origin!.port,
          path,
          method: req.method,
          headers,
        })
    upstreamRequest.on("response", (upstreamResponse) => {
      res.writeHead(upstreamResponse.statusCode ?? 502, pick(upstreamResponse.headers, RESPONSE_HEADERS))
      pipeline(upstreamResponse, res, () => {})
    })
    upstreamRequest.on("error", () => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.writeHead(502, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Threa API unreachable", code: "UPSTREAM_UNREACHABLE" }))
    })
    req.on("close", () => {
      if (!req.complete) upstreamRequest.destroy()
    })
    req.pipe(upstreamRequest)
  })

  server.listen(options.port, "127.0.0.1")
  return server
}
