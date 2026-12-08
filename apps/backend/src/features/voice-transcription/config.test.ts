import { describe, expect, it } from "bun:test"
import { VOICE_STEERING_BASE_TERMS, VOICE_STEERING_WORDS_MAX } from "@threahq/types"
import { resolveSteeringTerms } from "./config"

describe("resolveSteeringTerms", () => {
  it("unions the workspace and user sources after the baked-in terms", () => {
    // First arg = workspace-shared list, second = per-user list.
    expect(resolveSteeringTerms(["Langfuse", "pgvector"], ["Ariadne-Two"])).toEqual([
      "Threa",
      "Ariadne",
      "Langfuse",
      "pgvector",
      "Ariadne-Two",
    ])
  })

  it("dedupes case-insensitively across base, workspace, and user (earlier source wins)", () => {
    // workspace "Shared" beats user "shared"; "threa" collides with the baked-in term.
    expect(resolveSteeringTerms(["threa", "Shared"], ["shared", "Mine"])).toEqual([
      "Threa",
      "Ariadne",
      "Shared",
      "Mine",
    ])
  })

  it("caps the merged list at the baked-in terms plus two full lists", () => {
    const workspaceWords = Array.from({ length: VOICE_STEERING_WORDS_MAX }, (_, i) => `ws${i}`)
    const userWords = Array.from({ length: VOICE_STEERING_WORDS_MAX + 20 }, (_, i) => `user${i}`)
    expect(resolveSteeringTerms(workspaceWords, userWords)).toHaveLength(
      VOICE_STEERING_BASE_TERMS.length + 2 * VOICE_STEERING_WORDS_MAX
    )
  })
})
