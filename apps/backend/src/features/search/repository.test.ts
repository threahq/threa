import { describe, expect, mock, test } from "bun:test"
import type { Querier } from "../../db"
import { SearchRepository } from "./repository"

function makeDb() {
  const query = mock(() => Promise.resolve({ rows: [], rowCount: 0 }))
  return { query, _query: query } as unknown as Querier & { _query: ReturnType<typeof mock> }
}

function queryConfig(db: Querier & { _query: ReturnType<typeof mock> }) {
  return db._query.mock.calls[0]![0] as { text: string; values: unknown[] }
}

describe("SearchRepository search access", () => {
  test("uses the canonical root access predicate for non-member threads (INV-62)", async () => {
    const db = makeDb()
    await SearchRepository.getAccessibleStreamsWithMembers(db, {
      workspaceId: "ws_1",
      userId: "usr_member_of_root",
    })

    const { text, values } = queryConfig(db)
    expect(text).toContain("COALESCE(eff_s.root_stream_id, eff_s.id)")
    expect(text).toContain("eff_root.visibility =")
    expect(text).toContain("stream_id = eff_root.id AND member_id =")
    expect(values).toEqual(expect.arrayContaining(["ws_1", "usr_member_of_root", "public"]))
  })
})
