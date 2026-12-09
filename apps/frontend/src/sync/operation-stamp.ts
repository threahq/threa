let lastCreatedAt = 0

export function newOperationStamp(): { id: string; createdAt: number } {
  const createdAt = Math.max(Date.now(), lastCreatedAt + 1)
  lastCreatedAt = createdAt
  return { id: `op_${createdAt}_${Math.random().toString(36).slice(2)}`, createdAt }
}
