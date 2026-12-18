import { describe, expect, test } from "bun:test"
import {
  modelIdPattern,
  registryProblems,
  sourceModelIds,
  unknownModelIds,
  yamlModelIds,
  type KnownModels,
} from "./check-model-ids"

const KNOWN: KnownModels = {
  modelIds: ["anthropic/claude-sonnet-5", "subq/subq-savant-1.4", "deepgram/nova-3"],
  routes: [
    "anthropic:claude-sonnet-5",
    "openrouter:anthropic/claude-sonnet-5",
    "subq:subq-savant-1.4",
    "deepgram:nova-3",
  ],
  directIds: ["anthropic:claude-sonnet-5", "subq:subq-savant-1.4", "typesafe:jev-1.13.0"],
  decisionsModelId: "openrouter:typesafe/jev-1.13",
}
const PATTERN = modelIdPattern(KNOWN)

const DOC = [
  "## Inference Models",
  "### anthropic/claude-sonnet-5",
  "### subq/subq-savant-1.4",
  "## Decision Models",
  "### openrouter:typesafe/jev-1.13",
  "## Speech-to-Text Models",
  "### deepgram/nova-3",
].join("\n")

describe("check-model-ids", () => {
  test("finds whole-literal routes and model ids in source, skipping interpolated and embedded text", () => {
    const source = [
      'const a = "openrouter:anthropic/claude-sonnet-4.5"',
      "const b = `anthropic:claude-haiku-9`",
      "const c = `openrouter:${vendor}/model`",
      'const d = "see openrouter:anthropic/claude-sonnet-4.5 for details"',
      'const e = { model: "deepgram:nova-3" }',
      'const f = "openrouter"',
      'const g = "anthropic/claude-sonnet-4.5"',
      'const h = "subq/subq-savant-1.4"',
      'import x from "@ai-sdk/anthropic"',
      'const i = "unknownlab/model-1"',
      'const j = "anthropic/claude/extra"',
    ].join("\n")

    expect(sourceModelIds("x.ts", source, PATTERN)).toEqual([
      { file: "x.ts", line: 1, id: "openrouter:anthropic/claude-sonnet-4.5" },
      { file: "x.ts", line: 2, id: "anthropic:claude-haiku-9" },
      { file: "x.ts", line: 5, id: "deepgram:nova-3" },
      { file: "x.ts", line: 7, id: "anthropic/claude-sonnet-4.5" },
      { file: "x.ts", line: 8, id: "subq/subq-savant-1.4" },
    ])
  })

  test("finds model ids in eval YAML values and ignores comments", () => {
    const text = [
      "# model: openrouter:openai/gpt-4.1-mini",
      "      companion:",
      "        model: openrouter:openai/gpt-4.1-mini # was openrouter:openai/gpt-4o",
      '        model: "subq:subq-savant-1.4"',
    ].join("\n")

    expect(yamlModelIds("c.yaml", text, PATTERN)).toEqual([
      { file: "c.yaml", line: 3, id: "openrouter:openai/gpt-4.1-mini" },
      { file: "c.yaml", line: 4, id: "subq:subq-savant-1.4" },
    ])
  })

  test("accepts model ids, their routes, direct and decisions ids and reports anything else", () => {
    const uses = [
      { file: "a.ts", line: 1, id: "openrouter:anthropic/claude-sonnet-5" },
      { file: "a.ts", line: 2, id: "anthropic:claude-sonnet-5" },
      { file: "a.ts", line: 3, id: "openrouter:typesafe/jev-1.13" },
      { file: "a.ts", line: 4, id: "openrouter:anthropic/claude-sonnet-4.5" },
      { file: "a.ts", line: 5, id: "anthropic:claude-sonnet-5.5" },
      { file: "a.ts", line: 6, id: "anthropic/claude-sonnet-5" },
      { file: "a.ts", line: 7, id: "typesafe:jev-1.13.0" },
      { file: "a.ts", line: 8, id: "anthropic/claude-sonet-5" },
    ]

    expect(unknownModelIds(uses, KNOWN).map((problem) => problem.split(" uses ")[0])).toEqual([
      "a.ts:4",
      "a.ts:5",
      "a.ts:8",
    ])
  })

  test("passes a registry whose doc headings match it exactly", () => {
    expect(registryProblems(KNOWN, DOC)).toEqual([])
  })

  test("reports registry and doc drift in both directions", () => {
    const drifted: KnownModels = {
      ...KNOWN,
      modelIds: [...KNOWN.modelIds, "google/gemini-9"],
    }
    const doc = DOC.replace("### deepgram/nova-3", "### deepgram/nova-2").replace(
      "### openrouter:typesafe/jev-1.13",
      "### openrouter:typesafe/jev-1.12"
    )

    expect(registryProblems(drifted, doc)).toEqual([
      'docs/model-reference.md has no "### deepgram/nova-3" heading for this models.yaml entry',
      'docs/model-reference.md has no "### google/gemini-9" heading for this models.yaml entry',
      'docs/model-reference.md documents "### deepgram/nova-2", which models.yaml does not list',
      'docs/model-reference.md § Decision Models has no "### openrouter:typesafe/jev-1.13" heading',
    ])
  })
})
