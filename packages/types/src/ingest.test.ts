import { describe, expect, test } from "bun:test"
import { ingestOpSchema, toIngestText } from "./ingest"

describe("container removal ops", () => {
  test("hiding carries a flag and a version; a purge names only the container", () => {
    expect({
      hide: ingestOpSchema.safeParse({ op: "container.hidden.set", externalId: "C0SYNTH01", hidden: true, version: 1 })
        .success,
      hideWithoutVersion: ingestOpSchema.safeParse({
        op: "container.hidden.set",
        externalId: "C0SYNTH01",
        hidden: true,
      }).success,
      purge: ingestOpSchema.safeParse({ op: "container.purge", externalId: "C0SYNTH01" }).success,
      purgeWithoutContainer: ingestOpSchema.safeParse({ op: "container.purge" }).success,
    }).toEqual({ hide: true, hideWithoutVersion: false, purge: true, purgeWithoutContainer: false })
  })
})

describe("toIngestText", () => {
  test("drops NUL and lone surrogates and keeps surrogate pairs", () => {
    const raw = "a\u0000b \uD800c \uDC00d 😀"

    const cleaned = toIngestText(raw)

    expect(cleaned).toBe("ab c d 😀")
    expect(
      ingestOpSchema.safeParse({
        op: "author.upsert",
        externalId: "U0SYNTHA1",
        externalTeamId: "T0SYNTH00",
        name: cleaned,
        timezone: null,
        locale: null,
        guest: false,
        external: false,
        deactivated: false,
        version: 1,
      }).success
    ).toBe(true)
  })
})
