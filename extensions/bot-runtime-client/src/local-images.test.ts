import { describe, expect, test } from "bun:test"
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findLocalFileLinks, fileAttachmentLink, redactLocalFileLinks, uploadLocalFileLinks } from "./local-images"

function paths(markdown: string): string[] {
  return findLocalFileLinks(markdown).map((link) => link.path)
}

describe("findLocalFileLinks", () => {
  test("finds absolute, relative, angle-bracketed, titled and file: targets", () => {
    const markdown = [
      "![one](/tmp/one.png)",
      "![two](out/two.png)",
      "![three](</tmp/my shot.png>)",
      '![four](./four.png "Four")',
      "![five](file:///tmp/five%20x.png)",
    ].join("\n")
    expect(paths(markdown)).toEqual([
      "/tmp/one.png",
      "out/two.png",
      "/tmp/my shot.png",
      "./four.png",
      "/tmp/five x.png",
    ])
  })

  test("leaves web, data and attachment targets alone", () => {
    const markdown = [
      "![a](https://example.com/a.png)",
      "![b](http://example.com/b.png)",
      "![c](data:image/png;base64,AAAA)",
      "![d](attachment:attach_1)",
      "![e](//cdn.example.com/e.png)",
      "![f](#anchor)",
    ].join("\n")
    expect(paths(markdown)).toEqual([])
  })

  test("skips images inside fenced blocks and inline code", () => {
    const markdown = [
      "```md",
      "![fenced](/tmp/fenced.png)",
      "```",
      "~~~~",
      "![tilde](/tmp/tilde.png)",
      "```",
      "~~~~",
      "Use `![inline](/tmp/inline.png)` or ``![double](/tmp/double.png)``.",
      "But ![real](/tmp/real.png) is real.",
    ].join("\n")
    expect(paths(markdown)).toEqual(["/tmp/real.png"])
  })

  test("only image files count, so an echoed key or env file never uploads", () => {
    expect(paths("![k](/home/u/.ssh/id_rsa) ![e](../.env) ![p](/tmp/report.pdf) ![i](/tmp/SHOT.JPEG)")).toEqual([
      "/tmp/SHOT.JPEG",
    ])
  })

  test("skips an image that is a link's text", () => {
    expect(
      paths(
        "[![badge](/tmp/badge.png)](https://example.com) [see ![x](/tmp/x.png) here](https://e.com) `[` ![solo](/tmp/solo.png)"
      )
    ).toEqual(["/tmp/solo.png"])
  })

  test("parses many images and links on one line in linear time", () => {
    const line = (n: number) => "[l](https://e.test) ![i](/tmp/i.png) ".repeat(n)
    const fastest = (n: number) => {
      let best = Infinity
      for (let run = 0; run < 3; run++) {
        const started = performance.now()
        expect(paths(line(n))).toHaveLength(n)
        best = Math.min(best, performance.now() - started)
      }
      return best
    }
    fastest(400)
    fastest(1_600)
    // Linear work grows 4x; a quadratic scan would grow 16x.
    expect(fastest(1_600) / fastest(400)).toBeLessThan(8)
  })
})

describe("fileAttachmentLink", () => {
  test("labels by alt text, falling back to the escaped filename, with the chip metadata title", () => {
    const image = { mimeType: "image/png", sizeBytes: 12 }
    expect([
      fileAttachmentLink({ ...image, id: "attach_1", filename: "a.png" }, { alt: "Direction\n1" }),
      fileAttachmentLink({ ...image, id: "attach_2", filename: "[draft].png" }, { alt: " " }),
      fileAttachmentLink({ ...image, id: "attach_3", filename: "c.png" }, { alt: "a [b ] c\\d `e`" }),
    ]).toEqual([
      '[Direction 1](attachment:attach_1 "threa-attachment:filename=a.png&mimeType=image%2Fpng&sizeBytes=12")',
      '[\\[draft\\].png](attachment:attach_2 "threa-attachment:filename=%5Bdraft%5D.png&mimeType=image%2Fpng&sizeBytes=12")',
      '[a \\[b \\] c\\\\d \\`e\\`](attachment:attach_3 "threa-attachment:filename=c.png&mimeType=image%2Fpng&sizeBytes=12")',
    ])
  })
})

describe("redactLocalFileLinks", () => {
  test("hides every local image path, in code, HTML blocks and footnotes too, and leaves web images alone", () => {
    expect(
      redactLocalFileLinks(
        [
          "See ![shot](/home/u/shot.png), ![web](https://x.test/w.png) and `![c](/tmp/c.png)`",
          "<details>",
          "![d](/tmp/d.png)",
          "</details>",
          "[^1]: ![f](./f.png)",
        ].join("\n")
      )
    ).toBe(
      [
        "See [image: local path omitted], ![web](https://x.test/w.png) and `[image: local path omitted]`",
        "<details>",
        "[image: local path omitted]",
        "</details>",
        "[^1]: [image: local path omitted]",
      ].join("\n")
    )
  })
})

describe("uploadLocalFileLinks", () => {
  test("uploads each path once, rewrites every embed, and drops failures with a reason", async () => {
    const dir = mkdtempSync(join(tmpdir(), "local-images-"))
    writeFileSync(join(dir, "a.png"), "png")
    writeFileSync(join(dir, "id_rsa"), "key")
    symlinkSync(join(dir, "id_rsa"), join(dir, "logo.png"))
    const calls: string[] = []
    const result = await uploadLocalFileLinks(
      [
        "A ![one](a.png)",
        `B ![again](${dir}/a.png)`,
        "C ![gone](missing.png)",
        "D ![key](logo.png)",
        "E ![web](https://x.test/e.png)",
      ].join("\n"),
      dir,
      async (path) => {
        calls.push(path)
        return { id: `attach_${calls.length}` }
      },
      (uploaded, link) => `[${link.alt}](attachment:${uploaded.id})`
    )
    expect({ calls, result: result }).toEqual({
      calls: ["a.png", `${dir}/a.png`],
      result: {
        markdown:
          "A [one](attachment:attach_1)\nB [again](attachment:attach_2)\nC \nD \nE ![web](https://x.test/e.png)",
        uploaded: [{ id: "attach_1" }, { id: "attach_2" }],
        failed: [
          expect.stringMatching(/^missing\.png: ENOENT\b/),
          "logo.png: it links to a file that is not an allowed deliverable",
        ],
      },
    })
  })
})

test("should recognize only explicit allowlisted deliverable links", () => {
  const allowed = [
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "svg",
    "md",
    "pdf",
    "html",
    "csv",
    "txt",
    "mp4",
    "webm",
    "mov",
    "mp3",
    "wav",
    "ogg",
  ]
  expect(paths(allowed.map((ext) => `[file](/tmp/out.${ext})`).join(" "))).toEqual(
    allowed.map((ext) => `/tmp/out.${ext}`)
  )
  expect(
    paths(
      "[env](/tmp/.env) [key](/tmp/key.pem) [archive](/tmp/out.zip) [config](/tmp/out.json) [source](/tmp/out.ts) [relative](out.md) /tmp/bare.pdf"
    )
  ).toEqual([])
})

test("should reject a deliverable symlink to a secret before uploading", async () => {
  const dir = mkdtempSync(join(tmpdir(), "local-files-"))
  writeFileSync(join(dir, ".env"), "synthetic secret")
  symlinkSync(join(dir, ".env"), join(dir, "report.md"))
  const result = await uploadLocalFileLinks(
    `[report](${dir}/report.md)`,
    dir,
    async () => {
      throw new Error("must not upload")
    },
    () => "uploaded"
  )
  expect(result).toEqual({
    markdown: "",
    uploaded: [],
    failed: [`${dir}/report.md: it links to a file that is not an allowed deliverable`],
  })
})
