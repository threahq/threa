import { describe, expect, it } from "bun:test"
import { IMAGE_THUMBNAIL_GIF_MAX_FPS, planGifThumbnailFrames } from "./config"

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

describe("planGifThumbnailFrames", () => {
  it("drops frames for a high-framerate source while preserving total duration", () => {
    const raw = Array(12).fill(25)
    const plan = planGifThumbnailFrames(raw, 12)
    expect(plan.dropped).toBe(true)
    expect(plan.keep.length).toBeLessThan(12)
    expect(plan.keep.length).toBeGreaterThan(1)
    expect(sum(plan.delays)).toBe(sum(raw))
    for (const d of plan.delays) expect(d).toBeGreaterThanOrEqual(66)
  })

  it("caps the effective frame rate at the configured maximum", () => {
    const raw = Array(20).fill(20)
    const plan = planGifThumbnailFrames(raw, 20)
    expect(plan.dropped).toBe(true)
    const minInterval = Math.round(1000 / IMAGE_THUMBNAIL_GIF_MAX_FPS)
    for (const d of plan.delays) expect(d).toBeGreaterThanOrEqual(minInterval)
    expect(sum(plan.delays)).toBe(sum(raw))
  })
})
