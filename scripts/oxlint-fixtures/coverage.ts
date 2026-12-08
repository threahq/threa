import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/backend/tests/integration/skipped.test.ts": {
    source: "import { test } from 'bun:test'\ntest.skip('x', () => {})",
    rule: "threa/no-disabled-tests",
  },
  "tests/browser/orphaned-helper.spec.ts": {
    source: "import { test } from '@playwright/test'\ntest('x', async () => {})\npage.evaluate(() => document.title)",
    rule: "no-undef",
  },
  "tests/browser/globals.spec.ts": {
    source:
      "import { test } from '@playwright/test'\ntest('x', async ({ page }) => { await page.evaluate(() => [window.innerWidth, new URL(location.href), Bun.version]) })",
  },
  "tests/browser/fixme.spec.ts": {
    source: "import { test } from '@playwright/test'\ntest.fixme('x', async () => {})",
    rule: "threa/no-disabled-tests",
  },
  "extensions/pi-remote/src/focused.test.ts": {
    source: "import { describe } from 'bun:test'\ndescribe.only('x', () => {})",
    rule: "threa/no-disabled-tests",
  },
  "packages/cli/src/excluded.test.ts": { source: "xit('x', () => {})", rule: "threa/no-disabled-tests" },
  "apps/backend/src/lib/skip-helper.ts": { source: "export const run = () => describe.skip('x', () => {})" },
  "packages/crypto/src/module.test.ts": {
    source: "import { vi } from 'vitest'\nvi.mock('./keys')",
    rule: "threa/no-module-mock",
  },
  "apps/backend/tests/setup.ts": {
    source: "import { mock } from 'bun:test'\nmock.module('pg', () => ({}))",
    rule: "threa/no-module-mock",
  },
  "extensions/bot-runtime-client/src/transport-test-helpers.ts": {
    source: "import { mock } from 'bun:test'\nmock.module('socket.io-client', () => ({}))",
    rule: "threa/no-module-mock",
  },
  "apps/frontend/src/test/render-helpers.tsx": {
    source: "import { mock } from 'bun:test'\nmock.module('@/db', () => ({}))",
    rule: "threa/no-module-mock",
  },
  "packages/types/src/nested.ts": {
    source: "export const pick = (a: boolean, b: boolean) => (a ? 1 : b ? 2 : 3)",
    rule: "eslint-compat/no-nested-ternary",
  },
  "apps/public-site/src/components/Nested.astro": {
    source: "---\nconst { a, b } = Astro.props\nconst label = a ? 'a' : b ? 'b' : 'c'\n---\n<p>{label}</p>\n",
    rule: "eslint-compat/no-nested-ternary",
  },
  "apps/backend/evals/framework/nested.ts": {
    source: "export const status = (e: boolean, p: boolean) => (e ? 'ERROR' : p ? 'PASS' : 'FAIL')",
    rule: "eslint-compat/no-nested-ternary",
  },
  "scripts/unused-import.ts": {
    source: "import { join } from 'node:path'\nexport const x = 1",
    rule: "no-unused-vars",
  },
  "apps/backend/src/unused-local.ts": {
    source: "export function run() { const hasNewWrites = false; return 1 }",
    rule: "no-unused-vars",
  },
  "extensions/harness-daemon/src/unused-param.ts": {
    source: "export const link = (runtimeSessionId: string) => 1",
    rule: "no-unused-vars",
  },
  "apps/backend/src/ignored-unused.ts": {
    source:
      "export function run(_unused: string, { drop, ...rest }: { drop: number; keep: number }) {\n  const _ignored = 1\n  try { return rest } catch (error) { return null }\n}",
  },
} satisfies Record<string, OxlintFixtureCase>
