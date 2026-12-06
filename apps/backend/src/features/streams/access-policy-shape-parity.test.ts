import { describe, expect, test } from "bun:test"
import { StreamTypes } from "@threahq/types"
import { composeSql, sql } from "../../db"
import { anyUserLacksBrowseSql, viewerLacksBrowseSql } from "../workspaces"
import { docGrantReadableSql, threaStreamAccessPolicy } from "./access"

// Shape parity only: each policy fragment renders the {text, values} the access rule spliced inline before
// it moved to @threahq/record. Behavioural coverage is the access integration suites.
describe("Threa stream access policy shape parity", () => {
  const workspaceId = "ws_parity"
  const userIds = ["usr_parity", sql`reader.id`] as const

  test.each(userIds)("viewerLacksOpenReadSql renders viewerLacksBrowseSql for %p", (userId) => {
    expect(threaStreamAccessPolicy.viewerLacksOpenReadSql(workspaceId, userId)).toEqual(
      viewerLacksBrowseSql(workspaceId, userId)
    )
  })

  test("anyUserLacksOpenReadSql renders anyUserLacksBrowseSql", () => {
    const members = sql`SELECT rm.member_id FROM stream_members rm WHERE rm.workspace_id = ${workspaceId}`
    expect(threaStreamAccessPolicy.anyUserLacksOpenReadSql(workspaceId, members)).toEqual(
      anyUserLacksBrowseSql(workspaceId, members)
    )
  })

  test.each(userIds)("extraReadLegSql renders the doc-grant leg for %p", (userId) => {
    const expected = composeSql`(eff_s.type = ${StreamTypes.DOC} AND ${docGrantReadableSql(workspaceId, userId, "eff_s.id")})`
    expect({
      defaulted: threaStreamAccessPolicy.extraReadLegSql(workspaceId, userId, "eff_s", undefined),
      granted: threaStreamAccessPolicy.extraReadLegSql(workspaceId, userId, "eff_s", { docGrants: true }),
      withoutGrants: threaStreamAccessPolicy.extraReadLegSql(workspaceId, userId, "eff_s", { docGrants: false }),
    }).toEqual({ defaulted: expected, granted: expected, withoutGrants: sql`FALSE` })
  })
})
