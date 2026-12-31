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

  test("should accept a heartbeat only while its key is registered", async () => {
    const client = new TestClient()
    const call = async (path: string, body: unknown) => {
      const { status } = await client.request("POST", `/internal/enclave-runtimes/${path}`, body, {
        [INTERNAL_API_KEY_HEADER]: TEST_ENCLAVE_INTERNAL_API_KEY,
      })
      return status
    }
    const keyId = `eik_${crypto.randomUUID()}`

    expect({
      malformed: await call("heartbeat", {}),
      beforeRegistering: await call("heartbeat", { keyId }),
      register: await call("register-key", {
        instanceId: `enci_${crypto.randomUUID()}`,
        keyId,
        publicKey: Buffer.alloc(32, 7).toString("base64"),
      }),
      registered: await call("heartbeat", { keyId }),
      revoke: await call("revoke", { keyId }),
      revoked: await call("heartbeat", { keyId }),
    }).toEqual({
      malformed: 400,
      beforeRegistering: 404,
      register: 201,
      registered: 204,
      revoke: 204,
      revoked: 404,
    })
  })
})
