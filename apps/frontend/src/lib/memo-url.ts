export function memoDeepLink(workspaceId: string, memoId: string): string {
  return `/w/${encodeURIComponent(workspaceId)}/memory?memo=${encodeURIComponent(memoId)}`
}

export function buildMemoLink(workspaceId: string, memoId: string): string {
  return `${window.location.origin}${memoDeepLink(workspaceId, memoId)}`
}

export function parseMemoUrl(text: string): string | null {
  let url: URL
  try {
    url = new URL(text, window.location.origin)
  } catch {
    return null
  }

  if (url.origin !== window.location.origin) return null
  if (!/^\/w\/[^/]+\/memory\/?$/.test(url.pathname)) return null

  const memoId = url.searchParams.get("memo")
  if (!memoId || !memoId.startsWith("memo_")) return null

  return memoId
}
