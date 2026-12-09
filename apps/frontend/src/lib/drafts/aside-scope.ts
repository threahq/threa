import { asideDraftScope } from "@threahq/types"
import { asideDraftId } from "@/lib/ids"

export function newAsideDraftScope(asideId: string): string {
  return asideDraftScope(asideId, asideDraftId())
}

export { asideDraftScope, isAsideDraftScope, parseAsideDraftScope } from "@threahq/types"
