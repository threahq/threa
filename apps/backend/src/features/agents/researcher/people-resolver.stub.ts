import { assertNoHeldConnection } from "@threahq/backend-common"
import type { PeopleResolverLike, PersonResolution } from "./people-resolver"

export class StubPeopleResolver implements PeopleResolverLike {
  async resolve(): Promise<PersonResolution[] | null> {
    assertNoHeldConnection("stub:people-resolver.resolve")
    return null
  }
}
