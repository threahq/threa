const MARK_READ_UP_TO_HERE_EVENT = "threa:mark-read-up-to-here"

interface MarkReadUpToHereDetail {
  streamId: string
  eventId: string
}

export function dispatchMarkReadUpToHere(streamId: string, eventId: string): void {
  document.dispatchEvent(
    new CustomEvent<MarkReadUpToHereDetail>(MARK_READ_UP_TO_HERE_EVENT, {
      detail: { streamId, eventId },
    })
  )
}

export function addMarkReadUpToHereListener(listener: (detail: MarkReadUpToHereDetail) => void): () => void {
  const handleEvent = (event: Event) => {
    listener((event as CustomEvent<MarkReadUpToHereDetail>).detail)
  }

  document.addEventListener(MARK_READ_UP_TO_HERE_EVENT, handleEvent)
  return () => document.removeEventListener(MARK_READ_UP_TO_HERE_EVENT, handleEvent)
}

const MARK_UNREAD_EVENT = "threa:mark-unread"

interface MarkUnreadDetail {
  streamId: string
  messageId: string
}

export function dispatchMarkUnread(streamId: string, messageId: string): void {
  document.dispatchEvent(new CustomEvent<MarkUnreadDetail>(MARK_UNREAD_EVENT, { detail: { streamId, messageId } }))
}

export function addMarkUnreadListener(listener: (detail: MarkUnreadDetail) => void): () => void {
  const handleEvent = (event: Event) => {
    listener((event as CustomEvent<MarkUnreadDetail>).detail)
  }

  document.addEventListener(MARK_UNREAD_EVENT, handleEvent)
  return () => document.removeEventListener(MARK_UNREAD_EVENT, handleEvent)
}
