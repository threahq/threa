import { errors, type Page } from "@playwright/test"

export interface RenderSample {
  renders: number
  byComponent: Record<string, number>
}

export interface MeasuredSample extends RenderSample {
  beforeGlide: RenderSample | null
}

interface CounterState {
  counting: boolean
  lastCommitAt: number
  renders: number
  byComponent: Record<string, number>
  beforeGlide: RenderSample | null
  glideSeen: boolean
}

type CounterWindow = Window & { __renderCounter?: CounterState }

const QUIET_MS = 1_000
const QUIET_CAP_MS = 20_000

function installHook(): void {
  const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15])
  const PERFORMED_WORK = 1
  const GLIDE = "pane-glide"
  const state: CounterState = {
    counting: false,
    lastCommitAt: performance.now(),
    renders: 0,
    byComponent: {},
    beforeGlide: null,
    glideSeen: false,
  }
  ;(window as CounterWindow).__renderCounter = state

  const nameOf = (fiber: any): string => {
    const t = fiber.type
    if (!t) return "anonymous"
    if (typeof t === "function") return t.displayName || t.name || "anonymous"
    return (
      t.displayName ||
      t.render?.displayName ||
      t.render?.name ||
      t.type?.displayName ||
      t.type?.name ||
      t.type?.render?.name ||
      "anonymous"
    )
  }

  const walk = (next: any, prev: any): void => {
    if (COMPONENT_TAGS.has(next.tag) && (next.flags & PERFORMED_WORK) === PERFORMED_WORK) {
      state.renders++
      const name = nameOf(next)
      state.byComponent[name] = (state.byComponent[name] ?? 0) + 1
    }
    if (prev && next.child === prev.child) return
    for (let child = next.child; child; child = child.sibling) walk(child, child.alternate)
  }

  const renderers = new Map<number, unknown>()
  ;(window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers,
    inject(renderer: unknown) {
      renderers.set(renderers.size + 1, renderer)
      return renderers.size
    },
    checkDCE() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onScheduleFiberRoot() {},
    setStrictMode() {},
    onCommitFiberRoot(_id: number, root: any) {
      state.lastCommitAt = performance.now()
      if (!state.counting) return
      walk(root.current, root.current.alternate)
      if (state.glideSeen || !document.getAnimations().some((animation) => animation.id === GLIDE)) return
      state.glideSeen = true
      requestAnimationFrame(() => {
        state.beforeGlide = { renders: state.renders, byComponent: { ...state.byComponent } }
      })
    },
  }
}

export async function installRenderCounter(page: Page): Promise<void> {
  await page.addInitScript(installHook)
}

async function waitForQuiet(page: Page, label: string): Promise<void> {
  await page
    .waitForFunction(
      (quietMs) => performance.now() - (window as CounterWindow).__renderCounter!.lastCommitAt >= quietMs,
      QUIET_MS,
      { timeout: QUIET_CAP_MS, polling: 50 }
    )
    .catch((error: unknown) => {
      if (!(error instanceof errors.TimeoutError)) throw error
      throw new Error(`${label}: React kept committing for ${QUIET_CAP_MS}ms without a ${QUIET_MS}ms pause`)
    })
}

export async function measureRenders(page: Page, label: string, action: () => Promise<void>): Promise<MeasuredSample> {
  await waitForQuiet(page, `${label} (before)`)
  await page.evaluate(() => {
    const state = (window as CounterWindow).__renderCounter!
    state.renders = 0
    state.byComponent = {}
    state.beforeGlide = null
    state.glideSeen = false
    state.counting = true
  })
  await action()
  await waitForQuiet(page, label)
  const sample = await page.evaluate(() => {
    const state = (window as CounterWindow).__renderCounter!
    state.counting = false
    return { renders: state.renders, byComponent: state.byComponent, beforeGlide: state.beforeGlide }
  })
  if (sample.renders === 0) {
    throw new Error(
      `${label}: the render counter saw no component renders. React did not report commits to the stand-in DevTools hook, or the fiber tags/flags render-counter.ts reads have changed.`
    )
  }
  return sample
}
