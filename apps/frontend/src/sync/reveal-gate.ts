const REVEAL_TIMEOUT_MS = 2000

interface RevealState {
  revealed: boolean
  promise: Promise<void> | null
  resolve: (() => void) | null
}

const states = new Map<string, RevealState>()

function getState(workspaceId: string): RevealState {
  let state = states.get(workspaceId)
  if (!state) {
    state = { revealed: false, promise: null, resolve: null }
    states.set(workspaceId, state)
  }
  return state
}

export function markInitialRevealComplete(workspaceId: string): void {
  const state = getState(workspaceId)
  state.revealed = true
  state.resolve?.()
  state.resolve = null
}

export function waitForInitialReveal(workspaceId: string, timeoutMs = REVEAL_TIMEOUT_MS): Promise<void> {
  const state = getState(workspaceId)
  if (state.revealed) return Promise.resolve()

  if (!state.promise) {
    state.promise = new Promise<void>((resolve) => {
      state.resolve = resolve
    })
  }
  const revealPromise = state.promise

  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    void revealPromise.then(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

export function resetRevealGate(): void {
  states.clear()
}
