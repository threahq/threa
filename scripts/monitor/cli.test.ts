import { describe, expect, test } from "bun:test"
import { pickLogServices } from "./cli"

describe("flag parsing", () => {
  test("--service rejects a name that would filter to zero lines and read as no errors", () => {
    expect(pickLogServices(undefined)).toEqual(["backend", "control-plane", "enclave", "db-read-proxy"])
    expect(pickLogServices("backend")).toEqual(["backend"])
    expect(() => pickLogServices("backend-api")).toThrow("unknown --service: backend-api")
  })
})
