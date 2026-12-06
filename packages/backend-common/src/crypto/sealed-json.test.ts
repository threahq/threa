import { describe, expect, test } from "bun:test"
import { openJson, sealJson, type SealContext } from "./sealed-json"

const context: SealContext = { secret: "synthetic-seal-secret", keyLabel: "test-label", aad: ["tenant", "U0SYNTHA1"] }

describe("sealed JSON", () => {
  test("opens what it sealed", () => {
    const value = { token: "synthetic-token", scopes: ["a", "b"] }
    expect(openJson(context, sealJson(context, value))).toEqual(value)
  })

  test("refuses another owner's ciphertext", () => {
    const sealed = sealJson(context, { token: "synthetic-token" })
    expect(() => openJson({ ...context, aad: ["tenant", "U0SYNTHA2"] }, sealed)).toThrow()
  })

  test("refuses a ciphertext sealed under another key label", () => {
    const sealed = sealJson(context, { token: "synthetic-token" })
    expect(() => openJson({ ...context, keyLabel: "other-label" }, sealed)).toThrow()
  })

  test("refuses a payload of another version", () => {
    const sealed = sealJson(context, { token: "synthetic-token" })
    expect(() => openJson(context, { ...sealed, v: 1 })).toThrow("Invalid sealed JSON payload")
  })

  test("opens a workspace-integration ciphertext produced before sealing moved to this package", () => {
    const sealedBeforeMove = {
      v: 2,
      iv: "GehKN_QFfyOrAPlo",
      tag: "qVYwExTdYwvmMnrlyudxFQ",
      ciphertext:
        "eu8zRzTFV1fe6YbYs39EhKWfXgRnzT42xuReaBHflWsoYaz-29R1FO1-LgFJKmJNjgk7UBdo5Mxk7HtgBeQLpEYEYwWk-ACIucRX0m0nnn_U29Qunj79FqlUBJeTKR8Ewrxlfx8V4Q",
    }
    expect(
      openJson(
        {
          secret: "synthetic-fixture-secret",
          keyLabel: "workspace-integration-credentials",
          aad: ["ws_synthetic", "github"],
        },
        sealedBeforeMove
      )
    ).toEqual({ installationId: 7, accessToken: "synthetic-access-token", tokenExpiresAt: "2026-12-06T10:00:00.000Z" })
  })
})
