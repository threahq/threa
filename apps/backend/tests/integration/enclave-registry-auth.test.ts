import { describe, expect, test } from "bun:test"
import { INTERNAL_API_KEY_HEADER } from "@threahq/backend-common"
import { TestClient } from "../client"
import { TEST_ENCLAVE_INTERNAL_API_KEY } from "../test-server"

describe("enclave runtime registry auth", () => {
  test("should refuse enclave key registration when called with INTERNAL_API_KEY", async () => {
    const client = new TestClient()

    const internal = await client.internalRequest("POST", "/internal/enclave-runtimes/register-key", {})
    const enclave = await client.request(
      "POST",
      "/internal/enclave-runtimes/register-key",
      {},
      { [INTERNAL_API_KEY_HEADER]: TEST_ENCLAVE_INTERNAL_API_KEY }
    )

    expect({ internal: internal.status, enclave: enclave.status }).toEqual({ internal: 401, enclave: 400 })
  })
})
