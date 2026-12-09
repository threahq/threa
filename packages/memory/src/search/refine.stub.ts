import { assertNoHeldConnection } from "@threahq/backend-common"
import type { SearchRefinerLike, SearchRefineInput, SearchRefineResult } from "./refine"

export class StubSearchRefiner implements SearchRefinerLike {
  async refine(_input: SearchRefineInput): Promise<SearchRefineResult | null> {
    assertNoHeldConnection("stub:search-refine.refine")
    return null
  }
}
