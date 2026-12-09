export const DEFAULT_BACKFILL_CHUNK_SIZE = 500

export function chunkIds<T>(ids: readonly T[], size: number = DEFAULT_BACKFILL_CHUNK_SIZE): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size))
  }
  return chunks
}
