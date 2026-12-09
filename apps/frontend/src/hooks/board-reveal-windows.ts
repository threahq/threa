const windows = new Set<() => void>()

export function registerRevealWindow(close: () => void): () => void {
  windows.add(close)
  return () => {
    windows.delete(close)
  }
}

export function closeAllRevealWindows(): void {
  for (const close of [...windows]) close()
}
