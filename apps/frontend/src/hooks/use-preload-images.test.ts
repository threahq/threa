import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { FakeImage, stubImageDecoding } from "@/test/image"
import { resetRetainedImagesForTests, usePreloadImages } from "./use-preload-images"

describe("usePreloadImages", () => {
  beforeEach(() => {
    stubImageDecoding()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetRetainedImagesForTests()
  })

  it("should request a URL once across hook instances", () => {
    const urls = ["/a.webp"]
    renderHook(() => usePreloadImages(urls))
    renderHook(() => usePreloadImages(urls))

    expect(FakeImage.created.map((image) => image.src)).toEqual(["/a.webp"])
  })

  it("should stay unready until the image is decoded", async () => {
    const urls = ["/a.webp"]
    const { result } = renderHook(() => usePreloadImages(urls))
    expect(result.current).toBe(false)

    await act(async () => {
      FakeImage.created[0].finishDecode()
    })

    expect(result.current).toBe(true)
  })

  it("should become ready when the list is replaced by an equal one while its images decode", async () => {
    const { result, rerender } = renderHook(({ urls }) => usePreloadImages(urls), {
      initialProps: { urls: ["/a.webp"] },
    })
    rerender({ urls: ["/a.webp"] })

    await act(async () => {
      FakeImage.created[0].finishDecode()
    })

    expect(result.current).toBe(true)
  })
})
