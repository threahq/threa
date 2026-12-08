import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import {
  __resetCollapseCacheForTests,
  hydrateCollapseCache,
  getBlockCollapse,
  getRunCollapseMembers,
  setBlockCollapse,
} from "./collapse-cache"
import { db } from "@/db"

const BLOCK_COLLAPSE_LS_KEY = "threa:blockCollapse:v1"

describe("collapse-cache localStorage mirror", () => {
  beforeEach(async () => {
    __resetCollapseCacheForTests()
    await db.markdownBlockCollapse.clear()
    await db.linkPreviewCollapse.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("writes block-collapse toggles to localStorage synchronously", () => {
    setBlockCollapse("msg_1:code:abc", "msg_1", "code", true)

    const raw = localStorage.getItem(BLOCK_COLLAPSE_LS_KEY)
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw!) as Record<string, boolean>
    expect(parsed["msg_1:code:abc"]).toBe(true)
  })

  it("should restore run identities synchronously on reload alongside legacy booleans", async () => {
    setBlockCollapse("msg_1:run:head", "msg_1", "run", true, ["msg_1", "msg_2", "msg_3"])
    setBlockCollapse("msg_4:code:abc", "msg_4", "code", false)
    vi.resetModules()
    const fresh = await import("./collapse-cache")
    expect({
      collapsed: fresh.getBlockCollapse("msg_1:run:head"),
      members: fresh.getRunCollapseMembers("msg_1:run:head"),
      code: fresh.getBlockCollapse("msg_4:code:abc"),
    }).toEqual({ collapsed: true, members: ["msg_1", "msg_2", "msg_3"], code: false })
    fresh.__resetCollapseCacheForTests()
  })

  it("should migrate run member metadata from IDB into the synchronous mirror", async () => {
    await db.markdownBlockCollapse.put({
      id: "msg_1:run:head",
      messageId: "msg_1",
      kind: "run",
      collapsed: true,
      memberIds: ["msg_1", "msg_2"],
      updatedAt: Date.now(),
    })
    await hydrateCollapseCache()
    expect({
      collapsed: getBlockCollapse("msg_1:run:head"),
      members: getRunCollapseMembers("msg_1:run:head"),
      stored: JSON.parse(localStorage.getItem(BLOCK_COLLAPSE_LS_KEY)!),
    }).toEqual({
      collapsed: true,
      members: ["msg_1", "msg_2"],
      stored: { "msg_1:run:head": { collapsed: true, memberIds: ["msg_1", "msg_2"] } },
    })
  })

  it("hydrates IDB rows into localStorage on first migration so subsequent boots are sync", async () => {
    // Existing user: state lives in IDB, localStorage is empty.
    await db.markdownBlockCollapse.put({
      id: "msg_legacy:code:xyz",
      messageId: "msg_legacy",
      kind: "code",
      collapsed: false,
      updatedAt: Date.now(),
    })

    expect(localStorage.getItem(BLOCK_COLLAPSE_LS_KEY)).toBeNull()

    await hydrateCollapseCache()

    const parsed = JSON.parse(localStorage.getItem(BLOCK_COLLAPSE_LS_KEY)!) as Record<string, boolean>
    expect(parsed["msg_legacy:code:xyz"]).toBe(false)
  })
})
