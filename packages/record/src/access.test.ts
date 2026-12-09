import { describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { createStreamAccess } from "./access"
import { RecordStreamRepository } from "./streams"

const access = createStreamAccess({
  streams: RecordStreamRepository,
  viewerLacksOpenReadSql: () => sql`FALSE`,
  anyUserLacksOpenReadSql: () => sql`FALSE`,
  findUsersLackingOpenRead: async () => new Set<string>(),
  extraReadLegSql: () => sql`FALSE`,
  boundAliases: ["host_alias"],
})

function rejects(build: () => unknown): boolean {
  try {
    build()
    return false
  } catch {
    return true
  }
}

describe("createStreamAccess", () => {
  test("should throw when a correlated userId names an alias the fragment binds", () => {
    const correlated = (column: string) => ({
      predicate: rejects(() => access.streamAccessPredicateSql("ws_1", sql`${sql.raw(column)}`, "s.id")),
      condition: rejects(() => access.rootReadableConditionSql("ws_1", sql`${sql.raw(column)}`, "root")),
      withoutMembership: rejects(() =>
        access.rootReadableWithoutMembershipSql("ws_1", sql`${sql.raw(column)}`, "root")
      ),
    })
    const all = { predicate: true, condition: true, withoutMembership: true }
    const none = { predicate: false, condition: false, withoutMembership: false }

    expect({
      streamMembers: correlated("stream_members.member_id"),
      effS: correlated("eff_s.created_by"),
      effRoot: correlated("eff_root.created_by"),
      host: correlated("host_alias.user_id"),
      outer: correlated("reader.id"),
      plainId: rejects(() => access.streamAccessPredicateSql("ws_1", "usr_1", "s.id")),
    }).toEqual({ streamMembers: all, effS: all, effRoot: all, host: all, outer: none, plainId: false })
  })
})
