import { describe, test, expect } from "bun:test"
import { categoryFromMime, isAudioAttachment, type AttachmentCategory } from "./attachment-categories"

describe("categoryFromMime", () => {
  test("maps common mime types to expected categories", () => {
    const cases: Array<[string, AttachmentCategory]> = [
      ["image/png", "image"],
      ["image/jpeg", "image"],
      ["image/svg+xml", "image"],
      ["video/mp4", "video"],
      ["video/webm", "video"],
      ["audio/mpeg", "audio"],
      ["audio/x-wav", "audio"],
      ["application/pdf", "pdf"],

      ["application/msword", "doc"],
      ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "doc"],
      ["application/vnd.oasis.opendocument.text", "doc"],
      ["text/plain", "doc"],

      ["application/vnd.ms-excel", "sheet"],
      ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "sheet"],
      ["text/csv", "sheet"],

      ["application/vnd.ms-powerpoint", "slide"],
      ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "slide"],

      ["application/json", "code"],
      ["application/javascript", "code"],
      ["text/typescript", "code"],
      ["text/x-python", "code"],
      ["text/markdown", "code"],
      ["text/html", "code"],

      ["application/zip", "archive"],
      ["application/x-7z-compressed", "archive"],
      ["application/vnd.rar", "archive"],
    ]

    for (const [mime, expected] of cases) {
      expect(categoryFromMime(mime)).toBe(expected)
    }
  })

  test("ignores parameters and is case-insensitive", () => {
    expect(categoryFromMime("IMAGE/PNG")).toBe("image")
    expect(categoryFromMime("text/plain; charset=utf-8")).toBe("doc")
    expect(categoryFromMime("application/PDF")).toBe("pdf")
  })
})

describe("isAudioAttachment", () => {
  test("classifies by mime, falling back to extension only for generic mimes", () => {
    const cases: Array<[string, string]> = [
      ["audio/mpeg", "song.bin"],
      ["audio/webm;codecs=opus", "voice.webm"],
      ["application/octet-stream", "memo.M4A"],
      ["", "take.flac"],
      ["video/mp4", "clip.m4a"],
      ["application/octet-stream", "data.bin"],
      ["application/octet-stream", "mp3"],
    ]
    expect(cases.map(([mime, name]) => isAudioAttachment(mime, name))).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ])
  })
})
