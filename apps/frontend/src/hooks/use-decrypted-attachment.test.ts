import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { attachmentsApi } from "@/api"
import type { AttachmentRef } from "@/lib/crypto/attachment-crypto"
import * as attachmentCache from "@/lib/crypto/attachment-cache"
import { clearAllDecrypted } from "@/lib/crypto/decrypted-cache"
import { useDecryptedAttachment } from "./use-decrypted-attachment"

const WORKSPACE_ID = "ws_1"

function ref(): AttachmentRef {
  return {
    attachmentId: "att_1",
    key: "k",
    iv: "iv",
    filename: "photo.png",
    mimeType: "image/png",
    sizeBytes: 10,
  } as AttachmentRef
}

beforeEach(() => {
  // jsdom doesn't implement object URLs; stub them so the ready path can render.
  vi.stubGlobal("URL", { ...URL, createObjectURL: () => "blob:stub", revokeObjectURL: () => {} })
  vi.spyOn(attachmentCache, "subscribeToAttachmentBytes").mockReturnValue(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("useDecryptedAttachment", () => {
  it("reports pending and fires a fetch+decrypt request on a cache miss", () => {
    vi.spyOn(attachmentCache, "getCachedAttachmentBytes").mockReturnValue(undefined)
    const request = vi.spyOn(attachmentCache, "requestAttachmentBytes").mockResolvedValue({
      status: "pending",
      value: null,
    })

    const { result } = renderHook(() => useDecryptedAttachment(WORKSPACE_ID, ref()))

    expect(result.current).toEqual({ status: "pending" })
    expect(request).toHaveBeenCalledWith("att_1", expect.any(Function))
  })

  it("exposes a ready object URL once the bytes are cached", () => {
    vi.spyOn(attachmentCache, "getCachedAttachmentBytes").mockReturnValue({
      status: "decrypted",
      value: new Blob(["bytes"], { type: "image/png" }),
    })
    vi.spyOn(attachmentCache, "requestAttachmentBytes").mockResolvedValue({ status: "pending", value: null })

    const { result } = renderHook(() => useDecryptedAttachment(WORKSPACE_ID, ref()))

    expect(result.current).toEqual({ status: "ready", url: "blob:stub" })
  })

  it("should revoke the object URL on unmount and when the cache clears on lock", async () => {
    vi.restoreAllMocks()
    let created = 0
    const revokeObjectURL = vi.fn()
    vi.stubGlobal("URL", { ...URL, createObjectURL: () => `blob:${++created}`, revokeObjectURL })
    vi.spyOn(attachmentsApi, "getDownloadUrl").mockReturnValue(new Promise(() => {}))
    await attachmentCache.requestAttachmentBytes("att_1", async () => new Blob(["bytes"], { type: "image/png" }))

    try {
      renderHook(() => useDecryptedAttachment(WORKSPACE_ID, ref())).unmount()
      const { result } = renderHook(() => useDecryptedAttachment(WORKSPACE_ID, ref()))
      act(() => clearAllDecrypted())

      expect({ status: result.current.status, revoked: revokeObjectURL.mock.calls }).toEqual({
        status: "pending",
        revoked: [["blob:1"], ["blob:2"]],
      })
    } finally {
      attachmentCache.clearAttachmentBytesCache()
    }
  })
})
