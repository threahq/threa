import { describe, test, expect, spyOn } from "bun:test"
import { emojiArtStem, getAvatarUrl, getWorkspaceIconUrl, workspaceIconTileFor } from "./domain"

describe("emojiArtStem", () => {
  test("should name Noto's file when given single, FE0F, toned, keycap, flag and ZWJ glyphs", () => {
    expect(["😀", "❤️", "👍🏽", "#️⃣", "🇸🇪", "👨‍👩‍👧"].map(emojiArtStem)).toEqual([
      "1f600",
      "2764",
      "1f44d_1f3fd",
      "0023_20e3",
      "1f1f8_1f1ea",
      "1f468_200d_1f469_200d_1f467",
    ])
  })
})

describe("getAvatarUrl", () => {
  test("constructs workspace-scoped URL for valid avatar key", () => {
    // Matches the serving route: GET /api/workspaces/:workspaceId/users/:userId/avatar/:file (routes.ts)
    expect(getAvatarUrl("ws_123", "avatars/ws_123/mem_456/1700000000000", 256)).toBe(
      "/api/workspaces/ws_123/users/mem_456/avatar/1700000000000.256.webp"
    )
    expect(getAvatarUrl("ws_123", "avatars/ws_123/mem_456/1700000000000", 64)).toBe(
      "/api/workspaces/ws_123/users/mem_456/avatar/1700000000000.64.webp"
    )
  })

  test("returns undefined for null/undefined", () => {
    expect(getAvatarUrl("ws_123", null, 256)).toBeUndefined()
    expect(getAvatarUrl("ws_123", undefined, 64)).toBeUndefined()
  })

  test("returns undefined and logs error on malformed avatar key (wrong segment count)", () => {
    const spy = spyOn(console, "error").mockImplementation(() => {})
    expect(getAvatarUrl("ws_123", "avatars/ws_123", 256)).toBeUndefined()
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  test("returns undefined and logs error on malformed avatar key (wrong prefix)", () => {
    const spy = spyOn(console, "error").mockImplementation(() => {})
    expect(getAvatarUrl("ws_123", "files/ws_123/mem_456/12345", 256)).toBeUndefined()
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  test("returns undefined and logs error on workspaceId mismatch", () => {
    const spy = spyOn(console, "error").mockImplementation(() => {})
    expect(getAvatarUrl("ws_999", "avatars/ws_123/mem_456/1700000000000", 256)).toBeUndefined()
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })
})

describe("getWorkspaceIconUrl", () => {
  test("should build the served URL when the key belongs to the workspace", () => {
    expect(
      [256, 64].map((size) => getWorkspaceIconUrl("ws_123", "avatars/ws_123/workspace/1700000000000", size as 256 | 64))
    ).toEqual([
      "/api/workspaces/ws_123/icon/1700000000000.256.webp",
      "/api/workspaces/ws_123/icon/1700000000000.64.webp",
    ])
  })

  test("should return undefined when there is no key", () => {
    expect([getWorkspaceIconUrl("ws_123", null, 256), getWorkspaceIconUrl("ws_123", undefined, 64)]).toEqual([
      undefined,
      undefined,
    ])
  })

  test("should return undefined and log when the key is malformed or names another workspace", () => {
    const spy = spyOn(console, "error").mockImplementation(() => {})
    expect([
      getWorkspaceIconUrl("ws_123", "avatars/ws_123/usr_1/1700000000000", 256),
      getWorkspaceIconUrl("ws_999", "avatars/ws_123/workspace/1700000000000", 256),
    ]).toEqual([undefined, undefined])
    expect(spy).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })
})

describe("workspaceIconTileFor", () => {
  test("should pick the small tile up to 32 px and the large one above it when given display sizes", () => {
    expect([16, 32, 33, 64].map(workspaceIconTileFor)).toEqual([64, 64, 256, 256])
  })
})
