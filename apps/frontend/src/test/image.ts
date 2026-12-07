import { vi } from "vitest"
import { resetRetainedImagesForTests } from "@/hooks/use-preload-images"

// Radix Avatar.Image only renders its <img> once an off-screen preload reports
// "loaded"; in jsdom that never fires on its own, so stub window.Image to report
// loaded synchronously when a src is assigned. Radix resolves "loaded" from
// complete + naturalWidth, not just a load event. jsdom has no `decode` either.
class MockImage {
  private _src = ""
  complete = false
  naturalWidth = 0
  addEventListener() {}
  removeEventListener() {}
  setAttribute() {}
  decode(): Promise<void> {
    return Promise.resolve()
  }
  set src(value: string) {
    this._src = value
    this.complete = true
    this.naturalWidth = 1
  }
  get src() {
    return this._src
  }
}

/**
 * Make image loads and decodes resolve at once so image-vs-fallback precedence is
 * observable in jsdom. Pair with `vi.unstubAllGlobals()` in `afterEach`.
 */
export function stubImageLoading(): void {
  resetRetainedImagesForTests()
  vi.stubGlobal("Image", MockImage)
}

/** An `Image` whose decode the test settles: `finishDecode` or `failDecode`. */
export class FakeImage {
  static created: FakeImage[] = []
  src = ""
  private settle!: () => void
  private fail!: (error: Error) => void
  private readonly decoded = new Promise<void>((resolve, reject) => {
    this.settle = resolve
    this.fail = reject
  })
  constructor() {
    FakeImage.created.push(this)
  }
  decode(): Promise<void> {
    return this.decoded
  }
  finishDecode(): void {
    this.settle()
  }
  failDecode(): void {
    this.fail(new Error("decode failed"))
  }
}

/** Stub `Image` with {@link FakeImage}. Pair with `vi.unstubAllGlobals()` in `afterEach`. */
export function stubImageDecoding(): void {
  FakeImage.created = []
  resetRetainedImagesForTests()
  vi.stubGlobal("Image", FakeImage)
}
