import { streamLabel } from "@/lib/streams"
import { useWorkspaceStream, type CachedStream } from "@/stores/workspace-store"

export const pickStreamLabel = (row: CachedStream) => ({
  id: row.id,
  type: row.type,
  slug: row.slug,
  displayName: row.displayName,
  e2eEnabled: row.e2eEnabled,
  sealedNameCiphertext: row.sealedNameCiphertext,
})

export function useLiveDocTitle(
  workspaceId: string | undefined,
  docId: string | undefined,
  cachedTitle: string
): { title: string | null; label: string } {
  const stream = useWorkspaceStream(workspaceId, docId, pickStreamLabel)
  const title = stream?.displayName ? streamLabel(stream) : null
  return { title, label: title ?? (cachedTitle || (stream ? streamLabel(stream) : "Doc")) }
}
