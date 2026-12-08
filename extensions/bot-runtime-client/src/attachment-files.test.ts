import { describe, expect, test } from "bun:test"
import { attachmentLocalPath, safeAttachmentFilename } from "./attachment-files"

describe("safeAttachmentFilename", () => {
  test("replaces path separators and other unsafe characters", () => {
    expect(safeAttachmentFilename("a/b\\c:d?.txt")).toBe("a_b_c_d_.txt")
  })

  test("truncates an over-long name to 180 bytes but keeps its extension", () => {
    const name = safeAttachmentFilename(`${"a".repeat(400)}.png`)
    expect(name.endsWith(".png")).toBe(true)
    expect(new TextEncoder().encode(name).length).toBe(180)
  })

  test("should truncate a multi-byte (CJK) name to at most 180 bytes keeping its extension when it is over-long", () => {
    const name = safeAttachmentFilename(`${"日".repeat(400)}.png`)
    expect({ extension: name.slice(-4), bytes: new TextEncoder().encode(name).length }).toEqual({
      extension: ".png",
      bytes: 178,
    })
  })
})

describe("attachmentLocalPath", () => {
  test("sanitizes both segments, including a traversal-shaped one", () => {
    expect(attachmentLocalPath("/base", "..", "../x/y.png")).toBe("/base/_/.._x_y.png")
  })
})
