import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolCallEvent, ToolResultEvent } from "@earendil-works/pi-coding-agent"
import {
  base64ToBytes,
  decryptAttachmentBytes,
  encryptAttachmentBytes,
  openMessageAsString,
  parseSealedPayload,
  type StreamEnvelope,
} from "@threahq/bot-runtime-client"
import { __testing } from "./threa-remote"
import {
  attachmentRef,
  invocation as baseInvocation,
  sealingState as makeSealingState,
} from "./threa-remote.test-helpers"

// The full-vs-redacted trace policy for sealed (E2EE) turns. The crypto itself
// (BIK, claim hydration, seal/open) is covered by @threahq/bot-runtime-client's
// suite; these tests pin the harness-side policy: full detail is emitted ONLY
// when the turn is sealed, and the config toggle can only opt a sealed turn
// back to redacted — never unlock full detail for plaintext.

type SealedInvocation = Parameters<typeof __testing.shouldEmitFullTrace>[0]

const BASE_CONFIG = { baseUrl: "https://x", workspaceId: "ws_1", apiKey: "k" }

const sealingState = makeSealingState({ streamId: "stream_root", callbackToken: "cb" })

function invocation(overrides: Record<string, unknown> = {}): SealedInvocation {
  return baseInvocation("binv_1", 1, "hi", overrides) as unknown as SealedInvocation
}

function bashCall(command: string): ToolCallEvent {
  return { type: "tool_call", toolCallId: "tc_1", toolName: "bash", input: { command } } as unknown as ToolCallEvent
}

function bashResult(output: string, isError = false): ToolResultEvent {
  return {
    type: "tool_result",
    toolCallId: "tc_1",
    toolName: "bash",
    isError,
    content: [{ type: "text", text: output }],
  } as unknown as ToolResultEvent
}

let testStorageDirectory: string

beforeEach(async () => {
  await __testing.resetRuntimeForTesting()
  testStorageDirectory = mkdtempSync(join(tmpdir(), "pi-remote-sealed-test-"))
  await __testing.setStorageDirectoryForTesting(testStorageDirectory)
})

afterEach(async () => {
  await __testing.resetRuntimeForTesting()
  rmSync(testStorageDirectory, { recursive: true, force: true })
})

const tempDirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-sealed-attach-"))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}

describe("large attachments", () => {
  test("uploads a large file in parts through the workspace's upload routes with the bot key", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const path = join(tempDir(), "big.bin")
    writeFileSync(path, "abcd")
    const attachment = { id: "attach_1", filename: "big.bin", mimeType: "application/octet-stream", sizeBytes: 4 }
    const seen: Array<{ url: string; auth: string | null }> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") })
      if (url.endsWith("/attachments/uploads")) {
        return Response.json({ data: { attachment, partSizeBytes: 4, partCount: 1 } }, { status: 201 })
      }
      if (url.endsWith("/parts")) {
        return Response.json({
          data: {
            parts: [{ partNumber: 1, url: "https://storage.test/1", sizeBytes: 4 }],
            uploaded: [],
            expiresIn: 60,
          },
        })
      }
      if (url.endsWith("/complete")) return Response.json({ data: attachment }, { status: 201 })
      return new Response(null, { status: 200 })
    }) as typeof fetch)

    try {
      const uploaded = await __testing.attachmentUploader.uploadLargeAttachment({
        path,
        filename: "big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 4,
      })
      expect({ id: uploaded.id, seen }).toEqual({
        id: "attach_1",
        seen: [
          { url: "https://x/api/v1/workspaces/ws_1/attachments/uploads", auth: "Bearer k" },
          { url: "https://x/api/v1/workspaces/ws_1/attachments/attach_1/parts", auth: "Bearer k" },
          { url: "https://storage.test/1", auth: null },
          { url: "https://x/api/v1/workspaces/ws_1/attachments/attach_1/complete", auth: "Bearer k" },
        ],
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("sealed attachments (outbound)", () => {
  test("completeSealedWithMarkdown encrypts + uploads directives and seals the refs into the reply", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const dir = tempDir()
    const filePath = join(dir, "report.csv")
    const plaintext = new TextEncoder().encode("a,b\n1,2\n")
    writeFileSync(filePath, plaintext)

    const uploads: Array<{ filename: string; type: string; e2e: unknown; bytes: Uint8Array }> = []
    const completions: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      if (url.endsWith("/attachments")) {
        const form = init?.body as FormData
        const file = form.get("file") as Blob & { name?: string }
        uploads.push({
          filename: file.name ?? "",
          type: file.type,
          e2e: form.get("e2e"),
          bytes: new Uint8Array(await file.arrayBuffer()),
        })
        return jsonResponse({
          data: { id: "att_pi_1", filename: "encrypted", mimeType: "application/octet-stream", sizeBytes: 1 },
        })
      }
      if (url.endsWith("/sealed-complete")) {
        completions.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return jsonResponse({ data: {} })
      }
      throw new Error(`unexpected fetch: ${url}`)
    }) as typeof fetch)

    try {
      await __testing.completeSealedWithMarkdown(
        invocation({ sealing: sealingState }) as never,
        sealingState as never,
        `Done — data attached.\nTHREA_ATTACH: ${filePath}`,
        dir
      )
    } finally {
      fetchSpy.mockRestore()
    }

    // Ciphertext-only upload under the placeholder name, flagged e2e.
    expect(uploads).toEqual([expect.objectContaining({ e2e: "true", filename: "encrypted" })])
    expect(Array.from(uploads[0]!.bytes)).not.toEqual(Array.from(plaintext))
    // The completion binds the row and the sealed payload carries the ref.
    expect(completions).toEqual([expect.objectContaining({ sourceRevision: 1 })])
    const reply = (
      completions[0] as {
        reply: { messageId: string; ciphertext: string; envelope: StreamEnvelope; attachmentIds?: string[] }
      }
    ).reply
    expect(reply.attachmentIds).toEqual(["att_pi_1"])
    const payload = parseSealedPayload(
      await openMessageAsString({
        key: sealingState.replySsk,
        envelope: reply.envelope,
        ciphertext: base64ToBytes(reply.ciphertext),
      })
    )
    expect(payload.contentMarkdown).toBe("Done — data attached.")
    expect(payload.attachmentRefs).toHaveLength(1)
    const ref = payload.attachmentRefs[0]!
    expect(ref).toMatchObject({ attachmentId: "att_pi_1", filename: "report.csv", mimeType: "text/csv", sizeBytes: 8 })
    const decrypted = await decryptAttachmentBytes({ ciphertext: uploads[0]!.bytes, key: ref.key, iv: ref.iv })
    expect(new TextDecoder().decode(decrypted)).toBe("a,b\n1,2\n")
  })

  test("a missing directive file becomes a sealed failure note, not a dropped turn", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const completions: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      if (url.endsWith("/sealed-complete")) {
        completions.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return jsonResponse({ data: {} })
      }
      throw new Error(`unexpected fetch: ${url}`)
    }) as typeof fetch)

    try {
      await __testing.completeSealedWithMarkdown(
        invocation({ sealing: sealingState }) as never,
        sealingState as never,
        "Answer.\nTHREA_ATTACH: ./missing.bin",
        tempDir()
      )
    } finally {
      fetchSpy.mockRestore()
    }

    const reply = (
      completions[0] as { reply: { ciphertext: string; envelope: StreamEnvelope; attachmentIds?: string[] } }
    ).reply
    expect(reply.attachmentIds).toBeUndefined()
    const payload = parseSealedPayload(
      await openMessageAsString({
        key: sealingState.replySsk,
        envelope: reply.envelope,
        ciphertext: base64ToBytes(reply.ciphertext),
      })
    )
    expect(payload.contentMarkdown).toContain("Answer.")
    expect(payload.contentMarkdown).toContain("Attachment upload failed:")
    expect(payload.attachmentRefs).toEqual([])
  })
})

describe("sealed attachments (inbound)", () => {
  test("downloadSealedContextAttachments fetches, decrypts, and writes the real filenames", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const dir = tempDir()
    const plaintext = new TextEncoder().encode("inbound secret")
    const encrypted = await encryptAttachmentBytes(plaintext)
    const ref = attachmentRef("att_in_1", encrypted, {
      filename: "notes.md",
      mimeType: "text/markdown",
      sizeBytes: plaintext.length,
    })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes("/attachments/att_in_1/url"))
        return jsonResponse({ data: { url: "https://signed.example/att_in_1" } })
      if (url.startsWith("https://signed.example/")) return new Response(encrypted.ciphertext)
      throw new Error(`unexpected fetch: ${url}`)
    }) as typeof fetch)

    let lines: { contextLines: string[]; sourceLines: string[] }
    try {
      lines = await __testing.downloadSealedContextAttachments([ref], [], invocation() as never, dir)
    } finally {
      fetchSpy.mockRestore()
    }

    expect(lines.contextLines).toHaveLength(1)
    expect(lines.contextLines[0]).toContain("notes.md (text/markdown, 14 bytes)")
    expect(lines.contextLines[0]).toContain("[attached to the source message]")
    expect(lines.sourceLines).toHaveLength(1)
    expect(lines.sourceLines[0]).not.toContain("[attached to the source message]")
    const localPath = join(dir, ".threa-attachments", "binv_1", "att_in_1", "notes.md")
    expect(new TextDecoder().decode(readFileSync(localPath))).toBe("inbound secret")
  })

  test("keeps history-only attachments out of steer context", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const dir = tempDir()
    const encrypted = await encryptAttachmentBytes(new Uint8Array([9]))
    const ref = attachmentRef("att_history", encrypted, { filename: "old.txt" })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes("/attachments/att_history/url")) {
        return jsonResponse({ data: { url: "https://signed.example/att_history" } })
      }
      if (url.startsWith("https://signed.example/")) return new Response(encrypted.ciphertext)
      throw new Error(`unexpected fetch: ${url}`)
    }) as typeof fetch)

    let lines: { contextLines: string[]; sourceLines: string[] }
    try {
      lines = await __testing.downloadSealedContextAttachments([], [ref], invocation() as never, dir)
    } finally {
      fetchSpy.mockRestore()
    }

    expect({ contextLines: lines.contextLines.length, sourceLines: lines.sourceLines }).toEqual({
      contextLines: 1,
      sourceLines: [],
    })
  })
})

describe("shouldEmitFullTrace", () => {
  test("true only for a sealed turn with the toggle unset or on", () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    expect(__testing.shouldEmitFullTrace(invocation({ sealing: sealingState }))).toBe(true)
    __testing.setConfigForTesting({ ...BASE_CONFIG, sealedFullTrace: true })
    expect(__testing.shouldEmitFullTrace(invocation({ sealing: sealingState }))).toBe(true)
  })
})

describe("full trace detail (sealed turns)", () => {
  test("tool_call stays redacted by default (missed call sites fail safe)", () => {
    const payload = JSON.parse(__testing.formatToolCallTrace(bashCall("secret command"))) as {
      sections: Array<{ body: string }>
    }
    expect(payload.sections[0]!.body).toBe("Shell command omitted for safety.")
    expect(JSON.stringify(payload)).not.toContain("secret command")
  })

  test("tool_result carries the real output when full, a size summary otherwise", () => {
    const full = JSON.parse(
      __testing.formatToolResultTrace(bashResult("total 42\n-rw-r--r-- secrets.txt"), "full")
    ) as {
      sections: Array<{ label: string; body: string }>
    }
    expect(full.sections[0]).toMatchObject({ label: "Output", body: "total 42\n-rw-r--r-- secrets.txt" })

    const redacted = JSON.parse(__testing.formatToolResultTrace(bashResult("total 42\n-rw-r--r-- secrets.txt"))) as {
      sections: Array<{ body: string }>
    }
    expect(redacted.sections[0]!.body).toContain("omitted for safety")
    expect(JSON.stringify(redacted)).not.toContain("secrets.txt")
  })
})

describe("sealed turns put no plaintext on the wire", () => {
  const SECRET = "decrypted secret from the owner"

  function captureFetch() {
    const requests: Array<{ url: string; body: string }> = []
    const spy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      requests.push({ url, body: typeof init?.body === "string" ? init.body : "" })
      const data = url.endsWith("/bot-invocations/claim") ? claimResponse : {}
      return jsonResponse({ data })
    }) as typeof fetch)
    return { requests, spy }
  }
  let claimResponse: unknown = null

  test("should send no statusText when a sealed trace step records over the socket or HTTP", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const sealed = invocation({ sealing: sealingState })
    const socketCalls: unknown[][] = []
    __testing.setTransportForTesting({
      recordSealedSteps: async (...args: unknown[]) => {
        socketCalls.push(args)
        return true
      },
      disconnect: () => {},
    })
    await __testing.recordInvocationTraceStep(sealed as never, "thinking", "thinking it over", SECRET)
    __testing.setTransportForTesting(undefined)
    const { requests, spy } = captureFetch()
    try {
      await __testing.recordInvocationTraceStep(sealed as never, "thinking", "thinking it over", SECRET)
    } finally {
      spy.mockRestore()
    }

    expect({
      socketArgs: socketCalls.map((args) => args.length),
      httpFrameKeys: requests.map((request) => Object.keys(JSON.parse(request.body)).sort()),
      leaked: JSON.stringify([socketCalls, requests]).includes(SECRET),
    }).toEqual({
      socketArgs: [3],
      httpFrameKeys: [["ciphertext", "envelope", "stepId", "stepType"]],
      leaked: false,
    })
  })

  test("should fail an unopenable sealed claim with only the error class name when hydration throws", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    claimResponse = {
      ...invocation(),
      sealedContext: {
        callbackToken: "cb",
        wraps: [],
        prompt: { ciphertext: "AAAA", envelope: { v: 1, keyGeneration: 1, iv: "AAAA", aad: "AAAA" } },
        reply: { keyGeneration: 1, senderId: "bot_1" },
      },
    }
    const { requests, spy } = captureFetch()
    const ctx = {
      sessionManager: { getSessionId: () => "runtime_sealed" },
      isIdle: () => true,
      cwd: "/tmp",
      ui: { setStatus: () => {}, notify: () => {} },
    } as never
    try {
      const claimed = await __testing.claimNextInvocation(ctx)
      const failures = requests
        .filter((request) => request.url.endsWith("/bot-invocations/binv_1/fail"))
        .map((request) => JSON.parse(request.body).errorMessage)
      expect({ claimed, failures }).toEqual({ claimed: null, failures: ["Sealed turn failed: Error"] })
    } finally {
      spy.mockRestore()
      claimResponse = null
    }
  })

  test("should build the prompt from the decrypted context without a messages-API fetch when the turn is sealed", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const { requests, spy } = captureFetch()
    const ctx = {
      sessionManager: { getSessionId: () => "runtime_sealed" },
      isIdle: () => true,
      cwd: "/tmp",
      ui: { setStatus: () => {}, notify: () => {} },
    } as never
    try {
      const built = await __testing.buildInvocationPrompt(
        invocation({ sealing: sealingState, sealedContextText: "Recent sealed context" }) as never,
        ctx
      )
      expect({ requests, context: built.context }).toEqual({ requests: [], context: "Recent sealed context" })
    } finally {
      spy.mockRestore()
    }
  })

  test("should send only the error class name when a sealed turn fails", async () => {
    __testing.setConfigForTesting(BASE_CONFIG)
    const { requests, spy } = captureFetch()
    try {
      await __testing.failInvocation(invocation({ sealing: sealingState }) as never, new TypeError(SECRET))
      expect(requests.map((request) => JSON.parse(request.body).errorMessage)).toEqual([
        "Sealed turn failed: TypeError",
      ])
    } finally {
      spy.mockRestore()
    }
  })
})
