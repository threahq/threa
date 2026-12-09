import { PERF_CAPTURE_MAX_SAMPLES, type PerfMarkName, type PerformanceSample } from "@threahq/types"
import { accountStorageKey } from "@/lib/account-storage"

const CAPTURE_STORAGE_KEY = "threa:perf:capture"
const CONSENT_WORKSPACE_SUFFIX = "perf:consentWorkspace"
const PINNED_MAX = 48
const RING_CAPACITY = PERF_CAPTURE_MAX_SAMPLES - PINNED_MAX

export interface PerfCaptureLike {
  readonly startedAt: string
  mark(name: PerfMarkName, value?: number): void
  count(name: PerfMarkName): void
  time(name: PerfMarkName): () => void
  snapshot(): PerformanceSample[]
  acknowledge(samples: readonly PerformanceSample[]): void
  clear(): void
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now()
}

export class PerfCapture implements PerfCaptureLike {
  private buffer: PerformanceSample[] = new Array(RING_CAPACITY)
  private pinned: PerformanceSample[] = []
  private next = 0
  private filled = false
  private startedAtValue = new Date().toISOString()

  get startedAt(): string {
    return this.startedAtValue
  }

  mark(name: PerfMarkName, value?: number): void {
    this.push(value === undefined ? { name, at: now() } : { name, at: now(), value })
  }

  count(name: PerfMarkName): void {
    this.push({ name, at: now(), count: 1 })
  }

  time(name: PerfMarkName): () => void {
    const startedAt = now()
    return () => {
      this.push({ name, at: startedAt, value: now() - startedAt })
    }
  }

  snapshot(): PerformanceSample[] {
    return [...this.pinned, ...this.ringSamples()].sort((a, b) => a.at - b.at)
  }

  acknowledge(samples: readonly PerformanceSample[]): void {
    if (!samples.length) return
    const acknowledged = new Set(samples)
    const ring = this.ringSamples().filter((sample) => !acknowledged.has(sample))
    this.pinned = this.pinned.filter((sample) => !acknowledged.has(sample))
    this.buffer = new Array(RING_CAPACITY)
    ring.forEach((sample, index) => {
      this.buffer[index] = sample
    })
    this.next = ring.length % RING_CAPACITY
    this.filled = ring.length === RING_CAPACITY
    if (!this.pinned.length && !ring.length) this.startedAtValue = new Date().toISOString()
  }

  clear(): void {
    this.buffer = new Array(RING_CAPACITY)
    this.pinned = []
    this.next = 0
    this.filled = false
    this.startedAtValue = new Date().toISOString()
  }

  private ringSamples(): PerformanceSample[] {
    return this.filled
      ? [...this.buffer.slice(this.next), ...this.buffer.slice(0, this.next)]
      : this.buffer.slice(0, this.next)
  }

  private push(sample: PerformanceSample): void {
    if (sample.name.startsWith("draft.")) sample = { ...sample, at: Math.floor(sample.at / 1000) * 1000 }
    if (sample.name.startsWith("bootstrap.")) {
      if (this.pinned.length < PINNED_MAX) this.pinned.push(sample)
      return
    }
    this.buffer[this.next] = sample
    this.next = (this.next + 1) % RING_CAPACITY
    if (this.next === 0) this.filled = true
  }
}

const NO_OP_STOP = (): void => {}

export const NO_CAPTURE: PerfCaptureLike = Object.freeze({
  startedAt: "",
  mark: (): void => {},
  count: (): void => {},
  time: (): (() => void) => NO_OP_STOP,
  snapshot: (): PerformanceSample[] => [],
  acknowledge: (): void => {},
  clear: (): void => {},
})

function armedFromSearchParams(): boolean | null {
  if (typeof window === "undefined") return null
  const value = new URLSearchParams(window.location.search).get("perfCapture")
  if (value === "1" || value === "true") return true
  if (value === "0" || value === "false") return false
  return null
}

export function isCaptureArmed(): boolean {
  if (typeof window === "undefined") return false

  try {
    const paramFlag = armedFromSearchParams()
    if (paramFlag !== null) return paramFlag

    const stored = window.localStorage.getItem(CAPTURE_STORAGE_KEY)
    return stored === "1" || stored === "true"
  } catch {
    return false
  }
}

export function isPerfConsentRemembered(): boolean {
  if (typeof window === "undefined") return false
  const key = accountStorageKey(CONSENT_WORKSPACE_SUFFIX)
  if (!key) return false
  try {
    const workspaceId = window.localStorage.getItem(key)
    if (!workspaceId) return false
    const path = window.location.pathname
    return path === `/w/${workspaceId}` || path.startsWith(`/w/${workspaceId}/`)
  } catch {
    return false
  }
}

export function rememberPerfConsent(workspaceId: string, consented: boolean): void {
  const key = accountStorageKey(CONSENT_WORKSPACE_SUFFIX)
  if (!key) return
  try {
    if (consented) window.localStorage.setItem(key, workspaceId)
    else if (window.localStorage.getItem(key) === workspaceId) window.localStorage.removeItem(key)
  } catch {}
}

export interface PerfArmingSources {
  dev: boolean
  consent: boolean
}

const DISARMED: PerfArmingSources = { dev: false, consent: false }

let armingSources: PerfArmingSources = { dev: isCaptureArmed(), consent: false }
const armingListeners = new Set<() => void>()

function setArmingSources(next: PerfArmingSources): void {
  if (next.dev === armingSources.dev && next.consent === armingSources.consent) return
  armingSources = next
  for (const listener of armingListeners) listener()
}

export function getPerfArmingSources(): PerfArmingSources {
  return armingSources
}

export function subscribePerfArming(listener: () => void): () => void {
  armingListeners.add(listener)
  return () => {
    armingListeners.delete(listener)
  }
}

export function setPerfDevArmed(dev: boolean): void {
  setArmingSources({ ...armingSources, dev })
}

export function setPerfConsentArmed(consent: boolean): void {
  setArmingSources({ ...armingSources, consent })
}

export function resetPerfArming(): void {
  setArmingSources(DISARMED)
}

export function shouldArmCapture(sources: PerfArmingSources = armingSources): boolean {
  return sources.dev || sources.consent
}

export function isUploadPermitted(sources: PerfArmingSources = armingSources): boolean {
  return sources.consent
}

let moduleCapture: PerfCaptureLike = NO_CAPTURE

export function armPerfCapture(capture: PerfCaptureLike): void {
  moduleCapture = capture
}

export function getPerfCapture(): PerfCaptureLike {
  return moduleCapture
}
