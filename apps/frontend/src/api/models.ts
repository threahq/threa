import type { ModelCatalogEntry } from "@threahq/types"
import { v1 } from "./v1"

export const modelsApi = {
  list(workspaceId: string): Promise<ModelCatalogEntry[]> {
    return v1.get<ModelCatalogEntry[]>(workspaceId, "/models")
  },
}
