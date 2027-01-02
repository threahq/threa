import { describe, expect, test } from "bun:test"
import { WorkosApiKeyService } from "./api-key-service"

function serviceRejectingWith(error: unknown): WorkosApiKeyService {
  const service = new WorkosApiKeyService({
    apiKey: "sk_test",
    clientId: "client_test",
    redirectUri: "https://app.test/callback",
    cookiePassword: "x".repeat(32),
  })
  ;(service as unknown as { workos: unknown }).workos = {
    apiKeys: {
      createValidation: async () => {
        throw error
      },
    },
  }
  return service
}

async function outcome(error: unknown): Promise<"null" | "validated" | "rethrown" | "threw another error"> {
  try {
    const result = await serviceRejectingWith(error).validateApiKey("threa_bk_key")
    return result === null ? "null" : "validated"
  } catch (thrown) {
    return thrown === error ? "rethrown" : "threw another error"
  }
}

describe("WorkosApiKeyService.validateApiKey", () => {
  test("should return null when WorkOS rejects with 4xx and rethrow when it fails with 5xx or no status", async () => {
    expect({
      unauthorized: await outcome(Object.assign(new Error("Unauthorized"), { status: 401 })),
      notFound: await outcome(Object.assign(new Error("Not found"), { status: 404 })),
      serverError: await outcome(Object.assign(new Error("Bad gateway"), { status: 502 })),
      network: await outcome(new Error("fetch failed")),
    }).toEqual({ unauthorized: "null", notFound: "null", serverError: "rethrown", network: "rethrown" })
  })
})
