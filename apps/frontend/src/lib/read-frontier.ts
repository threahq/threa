export function resolveFrontierEventId(
  readState: { lastReadEventId: string | null } | undefined
): string | null | undefined {
  return readState?.lastReadEventId
}

export function resolveFrontierSequence(
  readState: { lastReadEventId: string | null; lastReadSequence: string | null } | undefined
): bigint | null | undefined {
  if (!readState) return undefined
  if (readState.lastReadSequence !== null) return BigInt(readState.lastReadSequence)
  return readState.lastReadEventId === null ? null : undefined
}

export function isPastFrontier(sequence: bigint, frontier: bigint | null | undefined): boolean {
  return frontier !== undefined && (frontier === null || sequence > frontier)
}
