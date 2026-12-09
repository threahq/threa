import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "const topic = message.contentMarkdown.split(/[.!?\\n]/)[0]",
    flagged: true,
    why: "split by a regex literal straight off the member (truncateAsTopic)",
  },
  {
    code: [
      "const MARKDOWN_LINK_PATTERN = /\\[[^\\]]*\\]\\(([^)]+)\\)/g",
      "const markdown = payload.contentMarkdown ?? ''",
      "for (const match of markdown.matchAll(MARKDOWN_LINK_PATTERN)) use(match)",
    ].join("\n"),
    flagged: true,
    why: "the pre-#1072 derive.ts shape: a ?? local and a *_PATTERN constant",
  },
  {
    code: "const BARE_URL = /https?:\\/\\/\\S+/g\nconst md = row.content_markdown!\nmd.match(BARE_URL)",
    flagged: true,
    why: "a non-null local of the snake_case column and a const bound to a regex literal",
  },
  {
    code: "const text = (message.contentMarkdown as string).trim().toLowerCase()\ntext.replace(new RegExp('x', 'g'), '')",
    flagged: true,
    why: "an as-cast through trim and toLowerCase, then new RegExp",
  },
  {
    code: "const { contentMarkdown: body } = message\nbody.search(linkRegex)",
    flagged: true,
    why: "a renamed destructured binding and a *Regex identifier",
  },
  {
    code: "function topic({ contentMarkdown }) { return contentMarkdown.replaceAll(/\\s+/g, ' ') }",
    flagged: true,
    why: "a destructured parameter",
  },
  {
    code: "const found = MENTION_RE.test(message.contentMarkdown)",
    flagged: true,
    why: "<regex>.test(contentMarkdown)",
  },
  {
    code: "const found = /@\\w+/.exec(message?.contentMarkdown ?? '')",
    flagged: true,
    why: "<regex>.exec over an optional chain with a fallback",
  },
  {
    code: "const parts = (edit ? next.contentMarkdown : prev.contentMarkdown).split(PATTERNS.LINK_PATTERN)",
    flagged: true,
    why: "a conditional over two members and a namespaced pattern",
  },
  {
    code: "const indented = item.contentMarkdown.replaceAll('\\n', '\\n  ')",
    flagged: false,
    why: "string-argument formatting (context-bag/render.ts)",
  },
  {
    code: "const lines = message.contentMarkdown.split('\\n')",
    flagged: false,
    why: "a string separator",
  },
  {
    code: "const parts = message.title.split(/\\s+/)",
    flagged: false,
    why: "a regex over another field",
  },
  {
    code: "const words = stripMarkdown(message.contentMarkdown).split(/\\s+/)",
    flagged: false,
    why: "a helper's output is not the markdown itself",
  },
  {
    code: "const score = 1\nconst out = message.contentMarkdown.split(score)",
    flagged: false,
    why: "a name ending in -re lowercase is not a regex",
  },
  {
    code: "function f(contentMarkdown) { const contentMarkdownLength = 1; return title.split(/x/) }",
    flagged: false,
    why: "a regex over an unrelated value in a scope that has a contentMarkdown binding",
  },
  {
    code: "const markdown = serialize(doc)\nmarkdown.matchAll(LINK_PATTERN)",
    flagged: false,
    why: "a markdown string that is not a message's contentMarkdown",
  },
]

test("flags regex operations over a message's contentMarkdown", () => {
  const { actual, expected } = lintCases("no-regex-over-content-markdown", CASES)

  expect(actual).toEqual(expected)
})
