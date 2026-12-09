import type { PoolClient } from "pg"
import { MemoryOutboxRepository } from "../outbox"
import type { Memo } from "./repository"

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
