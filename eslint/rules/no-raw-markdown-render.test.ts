import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function Row({ message }) { return <span>{message.contentMarkdown}</span> }",
    flagged: true,
    why: "a raw-markdown member as a JSX child",
  },
  {
    code: "function Row({ item }) { return <div title={item.contentPreview} /> }",
    flagged: true,
    why: "a raw-markdown member in a title attribute",
  },
  {
    code: "function Row({ stream }) { return <span>{stream.lastMessagePreview?.content}</span> }",
    flagged: true,
    why: "the lastMessagePreview.content chain",
  },
  {
    code: "function Row({ stream }) { const preview = stream.lastMessagePreview; return <span aria-label={preview?.content} /> }",
    flagged: true,
    why: "content of a local alias of lastMessagePreview",
  },
  {
    code: "function Row({ lastMessagePreview }) { return <span>{lastMessagePreview.content}</span> }",
    flagged: true,
    why: "content of a destructured lastMessagePreview prop",
  },
  {
    code: "function Row({ m, fallback }) { return <span>{m.contentMarkdown ?? fallback}</span> }",
    flagged: true,
    why: "unwrapping ??",
  },
  {
    code: "function Row({ m, on }) { return <span>{on && m.bodyMarkdown}</span> }",
    flagged: true,
    why: "the right side of &&",
  },
  {
    code: "function Row({ m, on }) { return <span>{on ? m.descriptionMarkdown : ''}</span> }",
    flagged: true,
    why: "a ternary branch",
  },
  {
    code: "function Row({ m }) { return <span title={`Said: ${m.promptMarkdown}`} /> }",
    flagged: true,
    why: "a template literal",
  },
  {
    code: "function Row({ m }) { return <span>{(m.markdownContent as string)!}</span> }",
    flagged: true,
    why: "as and ! wrappers",
  },
  {
    code: "function Row({ m }) { return <span>{m.contentMarkdown.slice(0, 80)}</span> }",
    flagged: true,
    why: "slicing keeps the markdown",
  },
  {
    code: "function Row({ message }) { const text = message.contentMarkdown; return <span>{text}</span> }",
    flagged: true,
    why: "a same-scope alias",
  },
  {
    code: "function Row({ message }) { const { contentMarkdown: body } = message; return <span>{body}</span> }",
    flagged: true,
    why: "a renaming destructure",
  },
  {
    code: "function Row({ contentMarkdown }) { return <span>{contentMarkdown}</span> }",
    flagged: true,
    why: "a destructured raw-markdown prop",
  },
  {
    code: "function Row({ message }) { return <span>{stripMarkdownToInline(message.contentMarkdown)}</span> }",
    flagged: false,
    why: "stripped before render",
  },
  {
    code: "function Row({ message }) { return <span>{truncateContent(message.contentMarkdown, 120)}</span> }",
    flagged: false,
    why: "truncated through the preview helper",
  },
  {
    code: "function Row({ message }) { return <MarkdownContent content={message.contentMarkdown} /> }",
    flagged: false,
    why: "handed to a markdown renderer prop",
  },
  {
    code: "function Row({ message }) { const markdown = stripMarkdownToInline(message.contentMarkdown); return <span>{markdown}</span> }",
    flagged: false,
    why: "a raw-markdown name holding stripped text",
  },
  {
    code: "function Row({ data }) { return <span>{data.renderMode !== 'markdown' ? data.title : ''}</span> }",
    flagged: false,
    why: "a comparison against the string 'markdown'",
  },
  {
    code: "function Row({ preview }) { return <span>{preview.content}</span> }",
    flagged: false,
    why: "content of an unrelated preview object, already stripped by its builder",
  },
  {
    code: "function Row({ message }) { const payload = { content: message.contentMarkdown }; return <span>{payload.content}</span> }",
    flagged: false,
    why: "known blind spot: a copy into a neutrally named field needs type info",
  },
]

test("flags raw markdown rendered as JSX text", () => {
  const { actual, expected } = lintCases("no-raw-markdown-render", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})
