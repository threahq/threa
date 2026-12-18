const windowsByScroller = new WeakMap<object, Set<() => void>>()

export function registerRevealWindow(scroller: object, close: () => void): () => void {
  let windows = windowsByScroller.get(scroller)
  if (!windows) {
    windows = new Set()
    windowsByScroller.set(scroller, windows)
  }
  windows.add(close)
  return () => {
    windows.delete(close)
  }
}

export function closeRevealWindows(scroller: object): void {
  for (const close of [...(windowsByScroller.get(scroller) ?? [])]) close()
}
