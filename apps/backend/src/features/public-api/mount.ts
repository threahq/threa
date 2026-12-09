import { PUBLIC_API_ROUTES } from "./routes"

export function toExpressPath(openApiPath: string): string {
  return openApiPath.replace(/\{(\w+)\}/g, ":$1")
}

export function assertHandlerParity(handlerOperationIds: Iterable<string>): void {
  const registryIds = new Set<string>(PUBLIC_API_ROUTES.map((route) => route.operationId))
  const handlerIds = new Set<string>(handlerOperationIds)

  const missing = [...registryIds].filter((id) => !handlerIds.has(id))
  if (missing.length > 0) {
    throw new Error(`Public API routes missing handlers: ${missing.join(", ")}`)
  }

  const extra = [...handlerIds].filter((id) => !registryIds.has(id))
  if (extra.length > 0) {
    throw new Error(`Public API handlers without a registry route: ${extra.join(", ")}`)
  }
}
