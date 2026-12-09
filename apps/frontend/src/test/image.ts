import { vi } from "vitest"
import { resetRetainedImagesForTests } from "@/hooks/use-preload-images"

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

export function stubImageLoading(): void {
  resetRetainedImagesForTests()
  vi.stubGlobal("Image", MockImage)
}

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

export function stubImageDecoding(): void {
  FakeImage.created = []
  resetRetainedImagesForTests()
  vi.stubGlobal("Image", FakeImage)
}
