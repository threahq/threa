export interface RevealWindow {
  close: () => void
  isOpen: () => boolean
}

const windowsByScroller = new WeakMap<object, Set<RevealWindow>>()

export function registerRevealWindow(scroller: object, revealWindow: RevealWindow): () => void {
  let windows = windowsByScroller.get(scroller)
  if (!windows) {
    windows = new Set()
    windowsByScroller.set(scroller, windows)
  }
  windows.add(revealWindow)
  return () => {
    windows.delete(revealWindow)
  }
}

export function closeRevealWindows(scroller: object): void {
  for (const { close } of [...(windowsByScroller.get(scroller) ?? [])]) close()
}

export function hasOpenRevealWindow(scroller: object): boolean {
  return [...(windowsByScroller.get(scroller) ?? [])].some(({ isOpen }) => isOpen())
}
