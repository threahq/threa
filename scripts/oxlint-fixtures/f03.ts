import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/panes/peer-pane.tsx": {
    source: "export const peer = (streamId, dmPeers) => dmPeers.find((p) => p.streamId === streamId)?.userId",
    rule: "threa/stream-label-owner",
  },
  "apps/frontend/src/lib/streams.ts": {
    source: "export const peer = (streamId, dmPeers) => dmPeers.find((p) => p.streamId === streamId)?.userId",
  },
  "apps/frontend/src/hooks/use-stream-label.test.ts": {
    source: "export const tag = (t) => (t.slug ? `#${t.slug}` : t.displayName)",
  },
  "apps/frontend/src/hooks/use-seal-name.ts": {
    source: "import { sealStreamRename } from '@/lib/crypto/stream-rename'\nexport const seal = sealStreamRename",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/stream-settings/rename.tsx": {
    source: "import { sealStreamRename } from '../../lib/crypto/stream-rename'\nexport const seal = sealStreamRename",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/hooks/use-rename-stream.ts": {
    source: "import { sealStreamRename } from '@/lib/crypto/stream-rename'\nexport const seal = sealStreamRename",
  },
  "apps/frontend/src/lib/crypto/__tests__/stream-rename.node.test.ts": {
    source: "import { sealStreamRename } from '../stream-rename'\nexport const seal = sealStreamRename",
  },
  "apps/frontend/src/hooks/use-forged-decrypt.ts": {
    source: "export const opts = (fields) => fields as DecryptMessageOpts",
    rule: "threa/no-decrypt-opts-assertion",
  },
  "apps/frontend/src/lib/crypto/decrypt-context.ts": {
    source: "export const opts = (fields) => fields as DecryptMessageOpts",
  },
} satisfies Record<string, OxlintFixtureCase>
