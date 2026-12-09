import { describe, expect, test } from "bun:test"
import * as ids from "./id"

const ULID = "[0-9A-HJKMNP-TV-Z]{26}"
const PREFIXED = new RegExp(`^(.+)_${ULID}$`)

describe("id owner", () => {
  test("every prefixed helper mints <prefix>_<ULID> under a prefix no other helper uses", () => {
    const { opaqueToken, ...prefixedHelpers } = ids
    const prefixes = Object.entries(prefixedHelpers).map(([name, mint]) => {
      const id = mint()
      return PREFIXED.exec(id)?.[1] ?? `${name} minted ${id}`
    })
    const malformed = prefixes.filter((prefix) => prefix.includes(" minted "))
    const duplicated = prefixes.filter((prefix, index) => prefixes.indexOf(prefix) !== index)

    expect({ malformed, duplicated, opaqueToken: new RegExp(`^${ULID}$`).test(opaqueToken()) }).toEqual({
      malformed: [],
      duplicated: [],
      opaqueToken: true,
    })
  })
})
