import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/status/new-preset.ts": {
    source: "export const newPreset = () => ({ id: `status_${crypto.randomUUID()}` })",
    rule: "threa/no-inline-id-minting",
  },
  "apps/frontend/src/calls/transfer.ts": {
    source: "import { ulid } from 'ulid'\nexport const mint = ulid",
    rule: "threa/no-inline-id-minting",
  },
  "apps/frontend/src/lib/ids.ts": {
    source: "import { ulid } from 'ulid'\nexport const perfCaptureId = () => `cap_${ulid()}`",
  },
  "apps/frontend/src/calls/transfer.test.ts": {
    source: "export const fixtureId = `transfer_${crypto.randomUUID()}`",
  },
  "apps/enclave/src/agent/reply.ts": {
    source: "import { ulid } from 'ulid'\nexport const mint = ulid",
    rule: "threa/no-inline-id-minting",
  },
  "apps/enclave/src/ids.ts": {
    source: "import { ulid } from 'ulid'\nexport const mintMessageId = () => `msg_${ulid()}`",
  },
} satisfies Record<string, OxlintFixtureCase>
