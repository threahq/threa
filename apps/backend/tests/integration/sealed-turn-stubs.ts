import type { RawChatResult } from "@threahq/enclave/src/llm"

export function textReply(text: string): RawChatResult {
  return { message: { content: text }, model: "stub/model", usage: { prompt_tokens: 10, completion_tokens: 5 } }
}

export function readUrlCall(url: string, callId: string): RawChatResult {
  return {
    message: {
      content: null,
      tool_calls: [
        { id: callId, type: "function", function: { name: "read_url", arguments: JSON.stringify({ url }) } },
      ],
    },
    model: "stub/model",
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  }
}

export async function withStubbedPage<T>(marker: string, run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(`<html><body><p>Spring tides tonight. ${marker}</p></body></html>`, {
      status: 200,
      headers: { "content-type": "text/html" },
    })) as unknown as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}
