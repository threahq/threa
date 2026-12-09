import * as Y from "yjs"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import type { DocUpdateView } from "@threahq/types"
import { applyServerUpdate } from "./block-rescue"
import { docLockName, type DocLocalCopies } from "./doc-local-copy"
import type { DocsApi } from "./doc-sync"

export class DocOpenElsewhereError extends Error {
  constructor() {
    super("The doc is open in a tab, which sends its edits")
  }
}

function withDocLock<T>(workspaceId: string, docId: string, fn: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return fn()
  return navigator.locks.request(docLockName(workspaceId, docId), { ifAvailable: true }, (lock) => {
    if (!lock) throw new DocOpenElsewhereError()
    return fn()
  }) as Promise<T>
}

export async function* rowsAfter(
  api: DocsApi,
  workspaceId: string,
  docId: string,
  after: number
): AsyncGenerator<DocUpdateView> {
  for (let cursor = after; ; ) {
    const { updates, hasMore } = await api.listUpdates(workspaceId, docId, cursor)
    yield* updates
    const last = updates.at(-1)
    if (!hasMore || !last) return
    cursor = last.seq
  }
}

export function deliverQueuedDocUpdate(params: {
  workspaceId: string
  docId: string
  update: string
  api: DocsApi
  localCopies: DocLocalCopies
}): Promise<void> {
  const { workspaceId, docId, update, api, localCopies } = params
  return withDocLock(workspaceId, docId, async () => {
    const copy = await localCopies.read(workspaceId, docId)
    if (!copy) {
      await api.postUpdate(workspaceId, docId, update)
      return
    }
    const server = new Y.Doc()
    const local = new Y.Doc()
    try {
      Y.applyUpdate(server, copy.state)
      Y.applyUpdate(local, Y.mergeUpdates([copy.state, ...copy.unsent, base64ToBytes(update)]))
      let seq = copy.seq
      for await (const row of rowsAfter(api, workspaceId, docId, seq)) {
        applyServerUpdate(local, server, base64ToBytes(row.update), null, true)
        seq = row.seq
      }
      const edits = Y.encodeStateAsUpdate(local, Y.encodeStateVector(server))
      await localCopies.write(workspaceId, docId, { state: Y.encodeStateAsUpdate(server), seq, unsent: edits })
      const result = await api.postUpdate(workspaceId, docId, bytesToBase64(edits))
      if (result.applied && result.seq === seq + 1) {
        Y.applyUpdate(server, edits)
        await localCopies.write(workspaceId, docId, {
          state: Y.encodeStateAsUpdate(server),
          seq: result.seq,
          unsent: null,
        })
      }
    } finally {
      server.destroy()
      local.destroy()
    }
  })
}
