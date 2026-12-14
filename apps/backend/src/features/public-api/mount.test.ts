import { describe, expect, it } from "bun:test"
import { USER_API_KEY_ELIGIBLE_SCOPES } from "@threahq/types"
import { PUBLIC_API_ROUTES } from "./routes"

describe("route scopes", () => {
  it("only requires scopes at least one API key type can be granted", () => {
    const grantable = new Set<string>(USER_API_KEY_ELIGIBLE_SCOPES)
    const ungrantable = PUBLIC_API_ROUTES.flatMap((route) =>
      (route.scopes ?? []).filter((scope) => !grantable.has(scope)).map((scope) => `${route.operationId}:${scope}`)
    )
    expect(ungrantable).toEqual([])
  })
})
