import { describe, expect, test } from "bun:test"
import { composeOutputValidator, findInternalSyntax, stripEchoedPointerTag } from "./output-guard"

describe("findInternalSyntax", () => {
  test("rejects a leading msg pointer tag", () => {
    expect(findInternalSyntax("[msg:msg_01KYCCZYDQQNMR18Q5VRTGX0C4 author:persona_system_ariadne] Hi")).toContain(
      "input-only"
    )
  })

  test("rejects tool-call markup", () => {
    const content = `<invoke name="workspace_research">
<parameter name="query">preview buggy lazy loading</parameter>
</invoke>`
    expect(findInternalSyntax(content)).toContain("tool-call markup")
  })

  test("rejects a markdown link targeting a tool name", () => {
    expect(
      findInternalSyntax("Handover's up: [message-share preview bug](delegate_task)", {
        toolNames: ["delegate_task", "send_message"],
      })
    ).toContain("delegate_task")
  })

  test("passes a message that discusses pointer tags mid-sentence", () => {
    const content =
      "Those `[msg:msg_… author:…]` tags aren't something I'm meant to output — they're metadata the system stamps onto each message in my context so I can reference/quote things structurally (that's what powers the forwarding/quoting feature). They show up prefixing messages in what I *see*, including my own prior replies."
    expect(findInternalSyntax(content, { toolNames: ["delegate_task"] })).toBeNull()
  })

  test("passes tool-call markup inside a fenced code block", () => {
    const content = `Here's what it looked like:

\`\`\`
<invoke name="workspace_research">
<parameter name="query">preview buggy lazy loading</parameter>
</invoke>
\`\`\`

That shouldn't have been sent.`
    expect(findInternalSyntax(content)).toBeNull()
  })

  test("should reject tool-call markup when a stray backtick run precedes it on the same line", () => {
    expect(
      findInternalSyntax('Run `bun test then <invoke name="workspace_research"> and check `notes` after')
    ).toContain("tool-call markup")
  })
})

describe("findInternalSyntax code-quoting forms", () => {
  const sample = '<invoke name="workspace_research">\n<parameter name="query">preview bugs</parameter>\n</invoke>'

  test("still rejects the markup quoted only in a blockquote", () => {
    expect(findInternalSyntax("> " + sample.split("\n")[0]!)).toContain("fenced code block")
  })
})

describe("composeOutputValidator", () => {
  test("runs the built-in guard first, then the caller's validator, then passes", async () => {
    const next = (content: string) => (content === "summary" ? "not a summary" : null)
    const validate = composeOutputValidator(["delegate_task"], next)

    expect(await validate("[msg:msg_1 author:persona_x] Hi")).toContain("input-only")
    expect(await validate("See [x](delegate_task)")).toContain("delegate_task")
    expect(await validate("summary")).toBe("not a summary")
    expect(await validate("All good.")).toBeNull()
  })
})

describe("stripEchoedPointerTag", () => {
  // Reported 2026-07-27: the THINKING step opened with the conversation-history
  // annotation the model had been fed, so the trace read as if Ariadne were
  // re-processing an older message. The committed reply was already clean —
  // `findInternalSyntax` covers that surface and this one had no guard at all.
  test("drops a leading pointer tag the model echoed back", () => {
    expect(
      stripEchoedPointerTag("[msg:msg_01ABC author:member_9]'s theme is already dark, so no change was made.")
    ).toBe("'s theme is already dark, so no change was made.")
  })

  test("keeps a tag the model quotes mid-sentence, which is a real reference", () => {
    const text = "The answer is in [msg:msg_01ABC] — see the second paragraph."
    expect(stripEchoedPointerTag(text)).toBe(text)
  })
})
