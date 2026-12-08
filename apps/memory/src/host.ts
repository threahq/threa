import { createStreamAccess } from "@threahq/record"
import {
  openMemoryHost,
  openStreamAccessPolicy,
  openWriteAuthorityFor,
  type MemoryHost,
  type StreamGate,
} from "@threahq/memory"
import { hiddenRootSql, IngestRepository, sealedStreamSql } from "./ingest/repository"

const access = createStreamAccess({ ...openStreamAccessPolicy, withheldRootSql: hiddenRootSql })

const ingestStreamGate: StreamGate = {
  isSealed: async (db, workspaceId, streamId) =>
    (await IngestRepository.filterSealedStreams(db, workspaceId, [streamId])).length > 0,
  isMirror: async () => false,
  sealedStreamSql,
  filterSealed: (db, workspaceId, streamIds) => IngestRepository.filterSealedStreams(db, workspaceId, streamIds),
}

/** The open host, with every stream under a hidden container withheld from all readers and from extraction. */
export const memoryServiceHost: MemoryHost = {
  ...openMemoryHost,
  access,
  streams: ingestStreamGate,
  writes: openWriteAuthorityFor(access),
}
