import { afterEach, describe, expect, it, vi } from "vitest"
import type { EnclaveConfig } from "./config"
import { createOpenRouterChat, OpenRouterRequestError } from "./llm"

const SECRET_PROMPT = "my decrypted diary entry"

describe("createOpenRouterChat", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should throw with status only when the error body echoes the prompt", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: { message: `invalid request: ${SECRET_PROMPT}` } }), { status: 400 })
    )
    const chat = createOpenRouterChat({
      openRouterBaseUrl: "https://openrouter.test/api/v1",
      openRouterApiKey: "sk-test",
    } as EnclaveConfig)

    const error = await chat({ model: "stub/model", messages: [{ role: "user", content: SECRET_PROMPT }] }).catch(
      (err: unknown) => err
    )

    expect(error).toEqual(new OpenRouterRequestError(400))
  })
})
