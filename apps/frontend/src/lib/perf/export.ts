import {
  type PerfDeviceClass,
  type PerformanceCapture,
  type PerformanceSample,
  performanceCaptureSchema,
} from "@threahq/types"
import { currentAppVersion } from "@/lib/app-build"
import { perfCaptureId } from "@/lib/ids"
import { type PerfCaptureLike } from "./capture"

/**
 * Coarse buckets from core count and memory only. Neither value is reported
 * verbatim: a raw `(cores, memory)` pair is a fingerprint, a bucket is not.
 */
export function deviceClass(): PerfDeviceClass {
  const nav = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { deviceMemory?: number })
  const cores = nav?.hardwareConcurrency ?? 0
  const memory = nav?.deviceMemory ?? 0
  if (cores >= 8 && memory >= 8) return "high"
  if (cores >= 4 || memory >= 4) return "mid"
  return "low"
}

export function exportCapture(
  capture: PerfCaptureLike,
  samples: readonly PerformanceSample[] = capture.snapshot()
): PerformanceCapture {
  return performanceCaptureSchema.parse({
    captureId: perfCaptureId(),
    appVersion: currentAppVersion() ?? "unknown",
    deviceClass: deviceClass(),
    startedAt: capture.startedAt,
    samples,
  })
}

interface PerfCaptureWindowHandle {
  export: () => PerformanceCapture
  clear: () => void
}

export function installCaptureWindowHandle(capture: PerfCaptureLike): void {
  if (typeof window === "undefined") return
  ;(window as Window & { __threaPerfCapture?: PerfCaptureWindowHandle }).__threaPerfCapture = {
    export: () => exportCapture(capture),
    clear: () => capture.clear(),
  }
}
