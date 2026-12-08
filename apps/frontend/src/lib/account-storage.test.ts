import { afterEach, describe, expect, it } from "vitest"
import { accountStorageKey, setStorageAccount } from "./account-storage"
import { readDraftTarget, writeDraftTarget, pushTargetMru, readTargetMru } from "./board-target-store"
import { listStagedDrafts, readStagedDraft, stageDraftContent } from "./drafts/draft-staging"
import { TEST_STORAGE_ACCOUNT } from "@/test/setup"

const ACCOUNT_A = "user_a"
const ACCOUNT_B = "user_b"
const WORKSPACE = "workspace_1"
const SCOPE = "stream_shared"

const body = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

afterEach(() => {
  setStorageAccount(TEST_STORAGE_ACCOUNT)
  localStorage.clear()
})

describe("account storage namespace", () => {
  it("should key by the account in scope and answer nothing when no account owns the tab", () => {
    setStorageAccount(ACCOUNT_A)
    expect(accountStorageKey("draft-stage:ws_1:scope")).toBe("threa:acct:user_a:draft-stage:ws_1:scope")

    setStorageAccount(null)
    expect(accountStorageKey("draft-stage:ws_1:scope")).toBeNull()
  })
})

describe("account-owned browser storage", () => {
  it("should keep one account's staged draft out of the next account's composer and reconcile", () => {
    setStorageAccount(ACCOUNT_A)
    stageDraftContent(WORKSPACE, SCOPE, body("A's unsent tail"))
    expect(readStagedDraft(WORKSPACE, SCOPE)?.contentJson).toEqual(body("A's unsent tail"))

    setStorageAccount(ACCOUNT_B)
    expect(readStagedDraft(WORKSPACE, SCOPE)).toBeNull()
    expect(listStagedDrafts(WORKSPACE)).toEqual([])

    stageDraftContent(WORKSPACE, SCOPE, body("B's own tail"))
    expect(listStagedDrafts(WORKSPACE)).toEqual([
      { scope: SCOPE, contentJson: body("B's own tail"), clientUpdatedAt: expect.any(Number) },
    ])

    // Back on A: A's own work is exactly where A left it, and B's clear did not
    // reach it.
    setStorageAccount(ACCOUNT_A)
    expect(readStagedDraft(WORKSPACE, SCOPE)?.contentJson).toEqual(body("A's unsent tail"))
  })

  it("should keep the board composer's target and recents with the account that chose them", () => {
    setStorageAccount(ACCOUNT_A)
    writeDraftTarget(WORKSPACE, "stream_a_private")
    pushTargetMru(WORKSPACE, "stream_a_private")

    setStorageAccount(ACCOUNT_B)
    expect(readDraftTarget(WORKSPACE)).toBe("")
    expect(readTargetMru(WORKSPACE)).toEqual([])

    setStorageAccount(ACCOUNT_A)
    expect(readDraftTarget(WORKSPACE)).toBe("stream_a_private")
    expect(readTargetMru(WORKSPACE)).toEqual(["stream_a_private"])
  })
})
