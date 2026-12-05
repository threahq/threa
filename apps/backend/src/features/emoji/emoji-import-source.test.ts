import { describe, expect, test } from "bun:test"
import { assignImportNames, isImportableImagePath, parseEmojiImportSource } from "./emoji-import-source"

describe("parseEmojiImportSource", () => {
  test("should read owner and repo when the link is a repository", () => {
    expect(parseEmojiImportSource("https://github.com/acme/emoji-pack")).toEqual({
      kind: "github",
      owner: "acme",
      repo: "emoji-pack",
      refAndPath: null,
    })
  })

  test("should keep everything after tree when the link is a folder", () => {
    expect(parseEmojiImportSource("https://github.com/acme/emoji-pack/tree/feature/new/packs/cats/?tab=x#top")).toEqual(
      { kind: "github", owner: "acme", repo: "emoji-pack", refAndPath: "feature/new/packs/cats" }
    )
  })

  test("should refuse when the link is not a GitHub repository or folder", () => {
    const rejected = [
      "not a url",
      "http://github.com/acme/emoji-pack",
      "https://gitlab.com/acme/emoji-pack",
      "https://github.com/acme",
      "https://github.com/acme/emoji-pack/blob/main/cat.png",
      "https://github.com/acme/emoji-pack/tree",
      "https://github.com:8443/acme/emoji-pack",
      "https://github.com/acme/..",
      "https://github.com/-acme/emoji-pack",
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
  test("should number a name when it is taken, empty, or given to an earlier file", () => {
    const taken = new Set(["smile", "party", "party2"])
    expect(
      assignImportNames(["Cat Face.png", "smile.png", "cat_face.gif", "party.png", ".png", "@.png"], (name) =>
        taken.has(name)
      )
    ).toEqual(["cat_face", "smile2", "cat_face2", "party3", "2", "_"])
  })

  test("should shorten the base when the number would push the name past the limit", () => {
    const long = "a".repeat(40)
    expect(assignImportNames([`${long}.png`, `${long}.gif`], () => false)).toEqual([
      "a".repeat(32),
      `${"a".repeat(31)}2`,
    ])
  })
})
