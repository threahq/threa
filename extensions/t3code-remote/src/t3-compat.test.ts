import { describe, expect, test } from "bun:test"
import { compareVersions } from "./t3-compat"

describe("compareVersions", () => {
  test("should order releases, nightlies and unparseable versions by semver precedence", () => {
    const sign = (a: string, b: string) => Math.sign(compareVersions(a, b) ?? Number.NaN)

    expect({
      patch: sign("0.1.17", "0.1.6"),
      nightlyOverPreviousRelease: sign("0.1.18-nightly.20261222.6640", "0.1.17"),
      nightlyUnderItsRelease: sign("0.1.18-nightly.20261222.6640", "0.1.18"),
      nightlyBuildNumbers: sign("0.1.18-nightly.20261222.6640", "0.1.18-nightly.20261222.6627"),
      nightlyDates: sign("0.1.18-nightly.20261221.9999", "0.1.18-nightly.20261222.6600"),
      numericUnderAlphanumeric: sign("1.0.0-9", "1.0.0-10a"),
      same: sign("0.1.6", "0.1.6"),
      unparseable: compareVersions("v0.1.6", "0.1.6"),
    }).toEqual({
      patch: 1,
      nightlyOverPreviousRelease: 1,
      nightlyUnderItsRelease: -1,
      nightlyBuildNumbers: 1,
      nightlyDates: -1,
      numericUnderAlphanumeric: -1,
      same: 0,
      unparseable: undefined,
    })
  })
})
