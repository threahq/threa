import type { OperationId } from "../routes"
import { API_VERSIONS, CURRENT_API_VERSION, type ApiVersion } from "@threahq/types"

export { API_VERSIONS, CURRENT_API_VERSION, type ApiVersion }

export interface VersionChangeContext {
  operationId: OperationId
}

export type OpenApiSpec = Record<string, unknown>

export interface VersionChange {
  version: ApiVersion
  description: string
  operations: ReadonlySet<OperationId>
  upgradeRequest?: (body: unknown, ctx: VersionChangeContext) => unknown
  downgradeResponse?: (payload: unknown, ctx: VersionChangeContext) => unknown
  downgradeSpec?: (spec: OpenApiSpec) => OpenApiSpec
}
