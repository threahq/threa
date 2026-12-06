import { describe, expect, test } from "bun:test"
import { assignImportNames, isImportableImagePath, parseEmojiImportSource } from "./emoji-import-source"

describe("parseEmojiImportSource", () => {
  test("should read owner and repo when the link is a repository", () => {
    expect(parseEmojiImportSource("https://github.com/acme/emoji-pack")).toEqual({
      kind: "github_folder",
      owner: "acme",
      repo: "emoji-pack",
      refAndPath: null,
    })
  })

  test("should keep everything after tree when the link is a folder", () => {
    expect(parseEmojiImportSource("https://github.com/acme/emoji-pack/tree/feature/new/packs/cats/?tab=x#top")).toEqual(
      { kind: "github_folder", owner: "acme", repo: "emoji-pack", refAndPath: "feature/new/packs/cats" }
    )
  })

  test("should keep everything after blob or raw when the link is a file in a repository", () => {
    const file = {
      kind: "github_file" as const,
      owner: "acme",
      repo: "emoji-pack",
      refAndPath: "feature/new/packs/pack.json",
    }
    expect(
      [
        "https://github.com/acme/emoji-pack/blob/feature/new/packs/pack.json",
        "https://github.com/acme/emoji-pack/raw/feature/new/packs/pack.json",
      ].map(parseEmojiImportSource)
    ).toEqual([file, file])
  })

  test("should take any other http(s) link as a manifest URL", () => {
    expect(
      [
        "https://packs.example.com/cats/emoji.yaml",
        "http://gitlab.example.org/raw/pack.json",
        "http://127.0.0.1/x",
      ].map(parseEmojiImportSource)
    ).toEqual([
      { kind: "url", url: "https://packs.example.com/cats/emoji.yaml" },
      { kind: "url", url: "http://gitlab.example.org/raw/pack.json" },
      { kind: "url", url: "http://127.0.0.1/x" },
    ])
  })

  test("should refuse when the link is neither a GitHub repository, folder or file, nor http(s)", () => {
    const rejected = [
      "not a url",
      "file:///etc/passwd",
      "ftp://packs.example.com/pack.json",
      "http://github.com/acme/emoji-pack",
      "https://github.com/acme",
      "https://github.com/acme/emoji-pack/issues",
      "https://github.com/acme/emoji-pack/blob/main",
      "https://github.com/acme/emoji-pack/raw/main",
      "https://github.com/acme/emoji-pack/tree",
      "https://github.com:8443/acme/emoji-pack",
      "https://github.com/acme/..",
      "https://github.com/acme/emoji-pack/tree/%2e%2e/x",
      "https://github.com/acme/emoji-pack/tree/main%2Fx",
      "https://github.com/-acme/emoji-pack",
      "https://user:secret@github.com/acme/emoji-pack",
      "https://user:secret@packs.example.com/pack.json",
      "https://token@packs.example.com/pack.json",
    ]
    expect(rejected.map(parseEmojiImportSource)).toEqual(rejected.map(() => null))
  })
})

describe("isImportableImagePath", () => {
  test("should accept only the image types an emoji can be made from", () => {
    const paths = ["a/cat.PNG", "dog.jpg", "dog.jpeg", "x.gif", "y.webp", "z.svg", "png", "dir.png/readme", "a.tiff"]
    expect(paths.filter(isImportableImagePath)).toEqual(["a/cat.PNG", "dog.jpg", "dog.jpeg", "x.gif", "y.webp"])
  })
})

describe("assignImportNames", () => {
  test("should number a name when it is taken, empty, or given to an earlier image", () => {
    const taken = new Set(["smile", "party", "party2"])
    expect(assignImportNames(["cat_face", "smile", "cat_face", "party", "", "_"], (name) => taken.has(name))).toEqual([
      "cat_face",
      "smile2",
      "cat_face2",
      "party3",
      "2",
      "_",
    ])
  })

  test("should shorten the base when the number would push the name past the limit", () => {
    const long = "a".repeat(32)
    expect(assignImportNames([long, long], () => false)).toEqual([long, `${"a".repeat(31)}2`])
  })
})
