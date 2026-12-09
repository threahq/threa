import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

const swallow =
  "export async function read(load: () => Promise<string>) { try { return await load() } catch { return null } }"
const noOpCatch = "export const read = (load: () => Promise<string>) => load().catch(() => null)"
const justified =
  "export async function read(load: () => Promise<string>) { try { return await load() } catch {\n  // INV-11-allow: best-effort read, the caller renders without it\n  return null\n} }"

export default {
  "apps/control-plane/src/features/b14-fixture/swallow.ts": {
    source: swallow,
    rule: "threa/no-silent-catch",
  },
  "apps/control-plane/src/features/b14-fixture/no-op-catch.ts": {
    source: noOpCatch,
    rule: "threa/no-silent-catch",
  },
  "apps/control-plane/src/features/b14-fixture/justified.ts": {
    source: justified,
  },
  "apps/control-plane/src/features/b14-fixture/swallow.test.ts": {
    source: swallow,
  },
  "packages/cli/src/b14-fixture.ts": {
    source: swallow,
    rule: "threa/no-silent-catch",
  },
  "packages/cli/src/b14-fixture.test.ts": {
    source: swallow,
  },
} satisfies Record<string, OxlintFixtureCase>
