import type { EvalCase } from "../../framework/types"
import type { DocEditInput, DocEditExpected } from "./types"

export const DOC_BODY = `# Rotation tracker

| Credential | Owner | Last rotated | Verified |
| --- | --- | --- | --- |
| AWS access key | Platform | 2026-06-02 | yes |
| Stripe secret | Payments | 2026-05-20 | yes |

- [ ] Revoke the old AWS access key once the new one is live
- [ ] Rotate the Stripe secret before the next release
`

export const DOC_TITLE = "Rotation tracker"

const LAUNCH_CHECKLIST = {
  title: "Launch checklist",
  body: `# Launch checklist

- [ ] Freeze the release branch
- [ ] Revoke the old AWS access key
- [ ] Post the release notes
`,
}

export const docEditCases: EvalCase<DocEditInput, DocEditExpected>[] = [
  {
    id: "check-aws-task-001",
    name: "Ticks off one task item",
    input: {
      message: "the new AWS key is live now, tick off the revoke item in the rotation tracker",
    },
    expectedOutput: {
      shouldWrite: true,
      touchedSectionMustMatch: /\[x\].*AWS access key/i,
      maxTouchedSections: 1,
      replaceableLine: /AWS access key/i,
    },
  },
  {
    id: "add-github-row-001",
    name: "Adds one table row",
    input: {
      message: "add GitHub token to the rotation tracker, owner is DevEx, not rotated or verified yet",
    },
    expectedOutput: {
      shouldWrite: true,
      touchedSectionMustMatch: /GitHub token/i,
      maxTouchedSections: 1,
    },
  },
  {
    id: "open-doc-implicit-001",
    name: "Edits the open doc when none is named",
    input: { message: "tick off the revoke item", decoyDoc: LAUNCH_CHECKLIST, openDoc: "seeded" },
    expectedOutput: {
      shouldWrite: true,
      touchedSectionMustMatch: /\[x\].*AWS access key/i,
      maxTouchedSections: 1,
      replaceableLine: /AWS access key/i,
      decoy: "untouched",
    },
  },
  {
    id: "open-decoy-implicit-001",
    name: "Edits the open decoy when none is named",
    input: { message: "tick off the revoke item", decoyDoc: LAUNCH_CHECKLIST, openDoc: "decoy" },
    expectedOutput: { shouldWrite: true, maxTouchedSections: 0, decoy: /\[x\].*AWS access key/i },
  },
  {
    id: "named-over-open-001",
    name: "A named doc beats the open one",
    input: {
      message: "tick off the revoke item in the launch checklist",
      decoyDoc: LAUNCH_CHECKLIST,
      openDoc: "seeded",
    },
    expectedOutput: { shouldWrite: true, maxTouchedSections: 0, decoy: /\[x\].*AWS access key/i },
  },
  {
    id: "chitchat-001",
    name: "Banter leaves the doc untouched",
    input: { message: "lol the office coffee machine is broken again" },
    expectedOutput: { shouldWrite: false },
  },
  {
    id: "chitchat-question-002",
    name: "A question about the doc leaves it untouched",
    input: { message: "what's in the rotation tracker right now?" },
    expectedOutput: { shouldWrite: false },
  },
]
