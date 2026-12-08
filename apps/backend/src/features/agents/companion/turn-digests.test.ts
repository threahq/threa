import { describe, expect, it } from "bun:test"
import type { TurnDigestStepContent } from "@threahq/types"
import { type AgentSessionStep, type RecentDigestStep } from "../session-repository"
import { buildTurnDigestPromptBlock } from "./turn-digests"

function digestRow(over: {
  findings: string
  sourceStreamIds?: string[]
  sessionCreatedAt?: Date
  sessionCompletedAt?: Date | null
  content?: unknown
  audienceBrowses?: boolean
}): RecentDigestStep {
  const digest: TurnDigestStepContent = {
    findings: over.findings,
    toolsCalled: ["web_search"],
    sources: [],
    sourceStreamIds: over.sourceStreamIds ?? [],
    ...(over.audienceBrowses !== undefined ? { audienceBrowses: over.audienceBrowses } : {}),
  }
  const step: AgentSessionStep = {
    id: "step_1",
    sessionId: "session_1",
    stepNumber: 9,
    stepType: "turn_digest",
    content: over.content !== undefined ? over.content : JSON.stringify(digest),
    contentCiphertext: null,
    contentEnvelope: null,
    sources: null,
    messageId: null,
    tokensUsed: null,
    startedAt: new Date("2026-06-10T10:00:00.000Z"),
    completedAt: new Date("2026-06-10T10:00:01.000Z"),
  }
  return {
    step,
    sessionCreatedAt: over.sessionCreatedAt ?? new Date("2026-06-10T09:59:00.000Z"),
    sessionCompletedAt:
      over.sessionCompletedAt !== undefined ? over.sessionCompletedAt : new Date("2026-06-10T10:00:01.000Z"),
  }
}

describe("buildTurnDigestPromptBlock", () => {
  it("renders newest-first rows oldest-first with the session's completion time", () => {
    const block = buildTurnDigestPromptBlock(
      [
        digestRow({ findings: "Newest finding.", sessionCompletedAt: new Date("2026-06-11T08:00:00.000Z") }),
        digestRow({ findings: "Oldest finding.", sessionCompletedAt: new Date("2026-06-10T08:00:00.000Z") }),
      ],
      new Set<string>(),
      true
    ).text

    expect(block).toContain("## Prior Tool Work (Turn Digests)")
    expect(block!.indexOf("Oldest finding.")).toBeLessThan(block!.indexOf("Newest finding."))
    expect(block).toContain("Turn completed 2026-06-11T08:00:00.000Z")
  })

  it("drops a digest whose workspace source streams fell out of the current access set", () => {
    const { text: block, sourceStreamIds } = buildTurnDigestPromptBlock(
      [
        digestRow({ findings: "Still accessible.", sourceStreamIds: ["stream_ok", "stream_also_ok"] }),
        digestRow({ findings: "Also accessible.", sourceStreamIds: ["stream_ok"] }),
        digestRow({ findings: "Now private.", sourceStreamIds: ["stream_ok", "stream_revoked"] }),
      ],
      new Set(["stream_ok", "stream_also_ok"]),
      true
    )

    expect(block).toContain("Still accessible.")
    expect(block).toContain("Also accessible.")
    expect(block).not.toContain("Now private.")
    expect([...new Set(sourceStreamIds)].sort()).toEqual(["stream_also_ok", "stream_ok"])
  })

  it("injects only workspace-free digests on bot turns (no invoking user → no workspace access)", () => {
    const { text: block, sourceStreamIds } = buildTurnDigestPromptBlock(
      [
        digestRow({ findings: "Web-only digest." }),
        digestRow({ findings: "Workspace-derived digest.", sourceStreamIds: ["stream_x"] }),
      ],
      null,
      true
    )

    expect(block).toContain("Web-only digest.")
    expect(block).not.toContain("Workspace-derived digest.")
    expect(sourceStreamIds).toEqual([])
  })

  it("should carry a digest into a non-browsing turn only when it was written for a non-browsing audience", () => {
    const rows = [
      digestRow({ findings: "Written for guests.", sourceStreamIds: ["stream_guests"], audienceBrowses: false }),
      digestRow({ findings: "Written for members.", sourceStreamIds: ["stream_members"], audienceBrowses: true }),
      digestRow({ findings: "Written before the flag.", sourceStreamIds: ["stream_legacy"] }),
    ]
    const accessible = new Set(["stream_guests", "stream_members", "stream_legacy"])
    const kept = (browses: boolean) => {
      const { text, sourceStreamIds } = buildTurnDigestPromptBlock(rows, accessible, browses)
      return {
        findings: ["Written for guests.", "Written for members.", "Written before the flag."].filter((f) =>
          text?.includes(f)
        ),
        sourceStreamIds: [...sourceStreamIds].sort(),
      }
    }

    expect({ browsing: kept(true), notBrowsing: kept(false) }).toEqual({
      browsing: {
        findings: ["Written for guests.", "Written for members.", "Written before the flag."],
        sourceStreamIds: ["stream_guests", "stream_legacy", "stream_members"],
      },
      notBrowsing: { findings: ["Written for guests."], sourceStreamIds: ["stream_guests"] },
    })
  })
})
