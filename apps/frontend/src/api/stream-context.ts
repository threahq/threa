import { api } from "./client"
import type {
  ContextCategory,
  ListStreamContextOccurrencesResponse,
  ListStreamContextResponse,
  StreamContextScope,
} from "@threahq/types"

export interface StreamContextFilters {
  q?: string
  from?: string
  before?: string
  after?: string
}

export interface ListStreamContextRequest extends StreamContextFilters {
  scope?: StreamContextScope
  category?: ContextCategory
  categories?: ContextCategory[]
  cursor?: string
  limit?: number
}

export interface ListStreamContextOccurrencesRequest extends StreamContextFilters {
  category: ContextCategory
  groupKey: string
  scope?: StreamContextScope
  cursor?: string
  limit?: number
}

function toQueryString(params: Record<string, string | number | string[] | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue
    if (Array.isArray(value)) {
      if (value.length > 0) search.set(key, value.join(","))
      continue
    }
    search.set(key, String(value))
  }
  const serialized = search.toString()
  return serialized ? `?${serialized}` : ""
}

export const streamContextApi = {
  list(
    workspaceId: string,
    streamId: string,
    request: ListStreamContextRequest = {}
  ): Promise<ListStreamContextResponse> {
    return api.get<ListStreamContextResponse>(
      `/api/workspaces/${workspaceId}/streams/${streamId}/context${toQueryString({ ...request })}`
    )
  },

  occurrences(
    workspaceId: string,
    streamId: string,
    request: ListStreamContextOccurrencesRequest
  ): Promise<ListStreamContextOccurrencesResponse> {
    return api.get<ListStreamContextOccurrencesResponse>(
      `/api/workspaces/${workspaceId}/streams/${streamId}/context/occurrences${toQueryString({ ...request })}`
    )
  },
}
