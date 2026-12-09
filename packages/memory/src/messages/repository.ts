import { sql, type Querier } from "@threahq/backend-common"

export const MessageIndexRepository = {
  async findEmbeddingSourceHashes(
    db: Querier,
    workspaceId: string,
    ids: string[]
  ): Promise<Map<string, string | null>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; embedding_source_hash: string | null }>(sql`
      SELECT id, embedding_source_hash FROM messages WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
    `)
    return new Map(result.rows.map((row) => [row.id, row.embedding_source_hash]))
  },

  async updateEmbeddings(
    db: Querier,
    workspaceId: string,
    rows: Array<{
      id: string
      embedding: number[]
      sourceHash: string
      expectedSourceHash: string | null
      observedContent?: string
    }>
  ): Promise<number> {
    if (rows.length === 0) return 0
    const ids = rows.map((row) => row.id)
    const embeddingLiterals = rows.map((row) => `[${row.embedding.join(",")}]`)
    const hashes = rows.map((row) => row.sourceHash)
    const expected = rows.map((row) => row.expectedSourceHash)
    const observed = rows.map((row) => row.observedContent ?? null)
    const result = await db.query(sql`
      UPDATE messages m
      SET embedding = v.embedding::vector, embedding_source_hash = v.source_hash
      FROM UNNEST(${ids}::text[], ${embeddingLiterals}::text[], ${hashes}::text[], ${expected}::text[], ${observed}::text[])
        AS v(id, embedding, source_hash, expected_hash, observed_content)
      WHERE m.workspace_id = ${workspaceId}
        AND m.id = v.id
        AND m.embedding_source_hash IS NOT DISTINCT FROM v.expected_hash
        AND m.embedding_source_hash IS DISTINCT FROM v.source_hash
        AND (v.observed_content IS NULL OR m.content_markdown = v.observed_content)
    `)
    return result.rowCount ?? 0
  },

  async clearEmbedding(db: Querier, workspaceId: string, id: string, observedContentMarkdown: string): Promise<void> {
    await db.query(sql`
      UPDATE messages
      SET embedding = NULL, embedding_source_hash = NULL
      WHERE workspace_id = ${workspaceId}
        AND id = ${id}
        AND content_markdown = ${observedContentMarkdown}
        AND embedding IS NOT NULL
    `)
  },

  async fillMissingSearchConfigs(
    db: Querier,
    workspaceId: string,
    rows: Array<{ id: string; searchConfig: string }>
  ): Promise<number> {
    if (rows.length === 0) return 0
    const result = await db.query(sql`
      UPDATE messages m
      SET search_config = v.search_config
      FROM UNNEST(${rows.map((row) => row.id)}::text[], ${rows.map((row) => row.searchConfig)}::text[]) AS v(id, search_config)
      WHERE m.workspace_id = ${workspaceId} AND m.id = v.id AND m.search_config IS NULL
    `)
    return result.rowCount ?? 0
  },
}
