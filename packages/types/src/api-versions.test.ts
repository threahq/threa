import { describe, expect, it } from "bun:test"
import { API_VERSIONS, CURRENT_API_VERSION } from "./api-versions"

describe("API_VERSIONS", () => {
  it("should keep API_VERSIONS strictly ascending with the newest as current when a version is added", () => {
    const ascending = [...new Set(API_VERSIONS)].sort()
    expect({ versions: [...API_VERSIONS], current: CURRENT_API_VERSION }).toEqual({
      versions: ascending,
      current: ascending[ascending.length - 1]!,
    })
  })
})
