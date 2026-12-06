import type { PoolClient } from "pg"
import { MemoryOutboxRepository } from "../outbox"
import type { Memo } from "./repository"

/**
 * Pokes the partners of the shared channels these memos were captured from, in
 * the caller's transaction (INV-4/7). Without it a partner sees a copied memo
 * change or retire only on its next sweep. Memos that never crossed are skipped.
 */
export async function publishSharedMemoChanges(client: PoolClient, memos: Memo[]): Promise<void> {
  const entries = memos.flatMap((memo) =>
    memo.sharedRootStreamId
      ? [
          {
            eventType: "memo:shared_changed" as const,
            payload: { workspaceId: memo.workspaceId, streamId: memo.sharedRootStreamId, memoId: memo.id },
          },
        ]
      : []
  )
  if (entries.length > 0) await MemoryOutboxRepository.insertMany(client, entries)
}
