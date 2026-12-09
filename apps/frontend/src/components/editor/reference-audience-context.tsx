import { createContext, useContext } from "react"
import type { ReferenceAudience } from "@threahq/types"

export const NO_REFERENCE_AUDIENCE: ReadonlyMap<string, ReferenceAudience> = new Map()

export const ReferenceAudienceContext = createContext<ReadonlyMap<string, ReferenceAudience>>(NO_REFERENCE_AUDIENCE)

export function useReferenceExposed(streamId: string | null | undefined): boolean {
  const audienceByStreamId = useContext(ReferenceAudienceContext)
  return !!streamId && audienceByStreamId.has(streamId)
}
