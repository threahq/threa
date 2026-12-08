import { describe, expect, test } from "bun:test"
import { toolTraceContent } from "./tool-trace"

describe("toolTraceContent", () => {
  test("trims every oversized section and caps the headline so the payload always fits", () => {
    const body = "y".repeat(5_000)
    const content = toolTraceContent({
      headline: "h".repeat(12_000),
      sections: [
        { label: "Arguments", body, lang: null },
        { label: "Output", body, lang: null },
        { label: "Details", body, lang: null },
      ],
    })
    const parsed = JSON.parse(content)
    expect({
      fits: content.length <= 9_500,
      headline: parsed.headline.length,
      labels: parsed.sections.map((s: { label: string }) => s.label),
    }).toEqual({
      fits: true,
      headline: 501,
      labels: ["Arguments", "Output", "Details"],
    })
  })
})
