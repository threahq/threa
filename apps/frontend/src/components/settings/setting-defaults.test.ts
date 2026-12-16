import { describe, expect, it } from "vitest"
import { DEFAULT_USER_PREFERENCES } from "@threahq/types"
import { isSettingChanged } from "./setting-defaults"

describe("isSettingChanged", () => {
  it("treats a preference missing from an older cached object as its default", () => {
    const { blockExitMode: _missing, ...cachedBeforeTheKeyExisted } = DEFAULT_USER_PREFERENCES

    expect(isSettingChanged("block-exit", cachedBeforeTheKeyExisted as typeof DEFAULT_USER_PREFERENCES)).toBe(false)
    expect(isSettingChanged("block-exit", { ...DEFAULT_USER_PREFERENCES, blockExitMode: "tripleEnter" })).toBe(true)
  })
})
