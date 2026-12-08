const textCache = new Map<string, Promise<string>>()

const TEXT_CACHE_ENTRIES = 3

export function fetchAttachmentText(url: string): Promise<string> {
  const cached = textCache.get(url)
  if (cached) return cached
  const request: Promise<string> = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`status ${res.status}`)
      return res.text()
    })
    .catch((err: unknown) => {
      if (textCache.get(url) === request) textCache.delete(url)
      throw err
    })
  textCache.set(url, request)
  if (textCache.size > TEXT_CACHE_ENTRIES) textCache.delete(textCache.keys().next().value!)
  return request
}
