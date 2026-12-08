import { describe, expect, test } from "bun:test"
import { PI_TOOL_TRACE_FORMAT, PiToolTraceSectionLabels } from "@threahq/types"
import { sanitizeInvocationStepContent } from "./sanitize"
import { plaintextMessageBody } from "./handlers"

function parse(content: string) {
  return JSON.parse(content) as Record<string, unknown>
}

describe("sanitizeInvocationStepContent", () => {
  test("drops unknown top-level fields", () => {
    const payload = JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline: "Ran tool",
      sections: [{ label: PiToolTraceSectionLabels.DETAILS, body: "ok", lang: null }],
      leakedSecret: "AKIAABCDEFGHIJKLMNOP",
      attackerMetadata: { token: "ghs_aaaaaaaaaaaaaaaaaaaaaa" },
    })

    const result = parse(sanitizeInvocationStepContent(payload))

    expect(Object.keys(result).sort()).toEqual(["format", "headline", "sections"])
    expect(JSON.stringify(result)).not.toContain("AKIA")
    expect(JSON.stringify(result)).not.toContain("ghs_")
  })

  test("replaces Arguments/Output/Error output bodies regardless of provided content", () => {
    const payload = JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline: "Ran tool",
      sections: [
        { label: PiToolTraceSectionLabels.ARGUMENTS, body: "AKIAABCDEFGHIJKLMNOP", lang: "json" },
        { label: PiToolTraceSectionLabels.OUTPUT, body: "ghs_aaaaaaaaaaaaaaaaaaaaaa", lang: "text" },
        { label: PiToolTraceSectionLabels.ERROR_OUTPUT, body: "DB_URL=postgres://u:secret@h/d", lang: "text" },
      ],
    })

    const result = parse(sanitizeInvocationStepContent(payload))

    expect(result.sections).toMatchObject([
      { body: "Tool arguments omitted for safety." },
      { body: "Tool output omitted for safety." },
      { body: "Tool output omitted for safety." },
    ])
    expect(JSON.stringify(result)).not.toContain("AKIA")
    expect(JSON.stringify(result)).not.toContain("ghs_")
    expect(JSON.stringify(result)).not.toContain("secret")
  })

  test("regex-redacts the Details body and the headline", () => {
    const payload = JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline: "AKIAABCDEFGHIJKLMNOP ran tool",
      sections: [{ label: PiToolTraceSectionLabels.DETAILS, body: "Saw AKIAABCDEFGHIJKLMNOP in env", lang: null }],
    })

    const result = parse(sanitizeInvocationStepContent(payload))
    const sections = result.sections as Array<Record<string, unknown>>

    expect(result.headline).toContain("[REDACTED]")
    expect(sections[0]!.body).toContain("[REDACTED]")
    expect(JSON.stringify(result)).not.toContain("AKIA")
  })

  test("caps headline, body, and lang lengths", () => {
    const payload = JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline: "a".repeat(5_000),
      sections: [{ label: PiToolTraceSectionLabels.DETAILS, body: "b".repeat(50_000), lang: "x".repeat(500) }],
    })

    const result = parse(sanitizeInvocationStepContent(payload))
    const sections = result.sections as Array<Record<string, unknown>>

    expect((result.headline as string).length).toBeLessThanOrEqual(200)
    expect((sections[0]!.body as string).length).toBeLessThanOrEqual(10_000)
    expect((sections[0]!.lang as string).length).toBeLessThanOrEqual(32)
  })

  test("falls back to plain regex redaction for non-trace JSON", () => {
    const result = sanitizeInvocationStepContent("token=AKIAABCDEFGHIJKLMNOP")
    expect(result).not.toContain("AKIA")
    expect(result).toContain("[REDACTED]")
  })
})

describe("plaintextMessageBody", () => {
  test("should list inline attachment references for the access gate when a markdown send cites them", () => {
    expect(plaintextMessageBody("see [plan.png](attachment:attach_inline)").attachmentIds).toEqual(["attach_inline"])
  })
})
