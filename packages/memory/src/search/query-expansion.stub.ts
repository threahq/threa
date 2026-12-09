import { assertNoHeldConnection } from "@threahq/backend-common"
import type { QueryExpanderLike, QueryExpansionContext } from "./query-expansion"

export class StubQueryExpander implements QueryExpanderLike {
  async expand(_query: string, _context: QueryExpansionContext): Promise<string[]> {
    assertNoHeldConnection("stub:query-expansion.expand")
    return []
  }
}
