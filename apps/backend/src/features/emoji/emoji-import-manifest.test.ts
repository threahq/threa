import { describe, expect, test } from "bun:test"
import { parseEmojiManifest, resolveManifestSrc } from "./emoji-import-manifest"

describe("parseEmojiManifest", () => {
  test("should read the emojis list when the manifest is emojipacks YAML", () => {
    const yaml = [
      "title: cats",
      "emojis:",
      "  - name: cat_nod",
      "    src: https://img.example.com/cat_nod.gif",
      "  - name: cat-wave",
      "    src: images/cat-wave.png",
    ].join("\n")
    expect(parseEmojiManifest(yaml, "cats.yaml")).toEqual([
      { name: "cat_nod", src: "https://img.example.com/cat_nod.gif" },
      { name: "cat-wave", src: "images/cat-wave.png" },
    ])
  })

  test("should never construct objects when the YAML names a custom type", () => {
    expect(parseEmojiManifest("emojis: !!js/function 'function () {}'", "x.yaml")).toBeNull()
  })

  test("should not apply YAML merge keys when the manifest uses <<", () => {
    const yaml = ["base: &base", "  party: https://img.example.com/party.gif", "emoji:", "  <<: *base"].join("\n")
    expect(parseEmojiManifest(yaml, "emoji.yaml")).toBeNull()
  })

  test("should read the map and skip aliases when the manifest is Slack JSON under emoji", () => {
    const json = JSON.stringify({
      ok: true,
      emoji: { party: "https://img.example.com/party.gif", yay: "alias:party" },
      cache_ts: "1",
    })
    expect(parseEmojiManifest(json, "emoji.json")).toEqual([
      { name: "party", src: "https://img.example.com/party.gif" },
    ])
  })

  test("should read files when the manifest is a Pleroma pack.json", () => {
    const json = JSON.stringify({
      pack: { description: "Blobs" },
      files: { blobcat: "blobcat.png", blobfox: "fox/blobfox.png" },
      files_count: 2,
    })
    expect(parseEmojiManifest(json, "pack.json")).toEqual([
      { name: "blobcat", src: "blobcat.png" },
      { name: "blobfox", src: "fox/blobfox.png" },
    ])
  })

  test("should read each line and ignore blanks and comments when the manifest is a Pleroma emoji.txt", () => {
    const text = "# blobs\n\nblobcat, blobcat.png, cats, blobs\r\nblobfox,fox/blobfox.png\n"
    expect(parseEmojiManifest(text, "emoji.txt")).toEqual([
      { name: "blobcat", src: "blobcat.png" },
      { name: "blobfox", src: "fox/blobfox.png" },
    ])
  })

  test("should report an unknown manifest when the content is no format it reads", () => {
    const unknown = [
      ["<html><body>Not here</body></html>", "pack.json"],
      ["just words", "pack"],
      [JSON.stringify([1, 2]), "pack.json"],
      [JSON.stringify({ ok: true }), "emoji.json"],
      [JSON.stringify({ emojis: [{ name: "a" }] }), "x.json"],
      [JSON.stringify({ files: { a: 1 } }), "pack.json"],
      ["{}", "pack.json"],
      ["no comma here", "emoji.txt"],
    ]
    expect(unknown.map(([text, name]) => parseEmojiManifest(text, name))).toEqual(unknown.map(() => null))
  })
})

describe("resolveManifestSrc", () => {
  const repo = { kind: "repo", dir: "packs/cats" } as const
  const url = { kind: "url", url: "https://packs.example.com/cats/pack.json" } as const

  test("should refuse a src when it climbs out of the repository", () => {
    const shallow = { kind: "repo", dir: "packs" } as const
    expect(["../../x.png", "../../../etc/passwd", ".."].map((src) => resolveManifestSrc(src, shallow))).toEqual([
      { kind: "refused" },
      { kind: "refused" },
      { kind: "refused" },
    ])
  })

  test("should keep an absolute http(s) URL and refuse any other scheme", () => {
    const srcs = ["https://img.example.com/a.png", "//img.example.com/b.png", "file:///etc/passwd", "data:image/png,x"]
    expect(srcs.map((src) => resolveManifestSrc(src, repo))).toEqual([
      { kind: "url", url: "https://img.example.com/a.png" },
      { kind: "url", url: "https://img.example.com/b.png" },
      { kind: "refused" },
      { kind: "refused" },
    ])
  })

  test("should refuse a URL when it carries credentials", () => {
    expect([repo, url].map((base) => resolveManifestSrc("https://user:secret@img.example.com/a.png", base))).toEqual([
      { kind: "refused" },
      { kind: "refused" },
    ])
  })
})
