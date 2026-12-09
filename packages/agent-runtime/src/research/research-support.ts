import type { SourceType } from "@threahq/types"

export interface ComposedAbortSignal {
  signal: AbortSignal
  cleanup: () => void
}

export function composeAbortSignal(params: {
  parent?: AbortSignal
  timeoutMs: number
  timeoutReason: string
}): ComposedAbortSignal {
  const { parent, timeoutMs, timeoutReason } = params
  const controller = new AbortController()

  const abortTimeout = () => {
    try {
      controller.abort(new DOMException(timeoutReason, "TimeoutError"))
    } catch {
      controller.abort(new Error(timeoutReason))
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = null
  if (timeoutMs <= 0) {
    abortTimeout()
  } else if (timeoutMs !== Infinity) {
    timer = setTimeout(abortTimeout, timeoutMs)
  }

  let parentListener: (() => void) | null = null
  if (parent) {
    if (parent.aborted) {
      controller.abort(parent.reason)
    } else {
      parentListener = () => controller.abort(parent.reason)
      parent.addEventListener("abort", parentListener, { once: true })
    }
  }

  const cleanup = () => {
    if (timer !== null) clearTimeout(timer)
    if (parentListener && parent) parent.removeEventListener("abort", parentListener)
  }

  return { signal: controller.signal, cleanup }
}

export function normalizeSourceType(type: string): SourceType {
  if (type === "github") return "github"
  if (type === "web") return "web"
  return "workspace"
}

export function readStringField(input: unknown, field: string): string | undefined {
  if (input && typeof input === "object" && field in input) {
    const value = (input as Record<string, unknown>)[field]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}
