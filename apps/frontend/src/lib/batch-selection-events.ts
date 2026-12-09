const START_BATCH_SELECT_EVENT = "threa:start-batch-select"

export type BatchSelectIntent = "moveToThread" | "splitConversation"

interface BatchSelectEventDetail {
  streamId: string
  intent: BatchSelectIntent
  preselectedMessageId?: string
}

export function dispatchStartBatchSelect(
  streamId: string,
  intent: BatchSelectIntent,
  preselectedMessageId?: string
): void {
  document.dispatchEvent(
    new CustomEvent<BatchSelectEventDetail>(START_BATCH_SELECT_EVENT, {
      detail: { streamId, intent, preselectedMessageId },
    })
  )
}

export function addStartBatchSelectListener(listener: (detail: BatchSelectEventDetail) => void): () => void {
  const handleEvent = (event: Event) => {
    listener((event as CustomEvent<BatchSelectEventDetail>).detail)
  }

  document.addEventListener(START_BATCH_SELECT_EVENT, handleEvent)
  return () => document.removeEventListener(START_BATCH_SELECT_EVENT, handleEvent)
}
