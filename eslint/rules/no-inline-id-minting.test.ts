import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "import { ulid } from 'ulid'\nexport const transferId = `callxfer_${ulid()}`",
    flagged: true,
    why: "the calls service minting callxfer_ inline",
  },
  {
    code: "import { monotonicFactory as factory } from 'ulid'\nexport const next = factory()",
    flagged: true,
    why: "any value import of ulid, aliased",
  },
  { code: "export { ulid } from 'ulid'", flagged: true, why: "a re-export that would launder ulid" },
  {
    code: "export const preset = () => ({ id: `status_${crypto.randomUUID()}` })",
    flagged: true,
    why: "the status preset id built from crypto.randomUUID, which the import ban cannot see",
  },
  {
    code: "const NEW_PRESET_ID_PREFIX = 'status_'\nexport const preset = () => `${NEW_PRESET_ID_PREFIX}${crypto.randomUUID()}`",
    flagged: true,
    why: "a prefix held in a constant",
  },
  {
    code: "import { randomUUID } from 'node:crypto'\nexport const slug = `eval-${randomUUID().slice(0, 8)}`",
    flagged: true,
    why: "a truncated token behind a hyphen",
  },
  {
    code: "export const id = 'write_' + globalThis.crypto?.randomUUID()",
    flagged: true,
    why: "string concatenation through an optional call",
  },
  {
    code: "export const id = (prefix: string) => prefix + crypto.randomUUID().replaceAll('-', '')",
    flagged: true,
    why: "concatenating a runtime prefix",
  },
  {
    code: "export const id = `msg_${String(crypto.randomUUID())}`",
    flagged: true,
    why: "a token wrapped in another call",
  },
  {
    code: "import { randomUUID } from 'node:crypto'\nexport const claimToken = randomUUID()",
    flagged: false,
    why: "a bare randomUUID token carries no prefix",
  },
  {
    code: "import type { ULID } from 'ulid'\nexport type Id = ULID",
    flagged: false,
    why: "a type-only import mints nothing",
  },
  {
    code: "import { randomUUID } from 'node:crypto'\nexport const staged = (dir: string) => `${dir}/${randomUUID()}`",
    flagged: false,
    why: "a file path segment is not a prefixed id",
  },
  {
    code: "export const key = (prefix: string) => `${prefix}:${encodeURIComponent(crypto.randomUUID())}`",
    flagged: false,
    why: "a colon-separated storage key, with the token wrapped in another call",
  },
  {
    code: "export const key = (prefix: string) => `${prefix}:${crypto.randomUUID()}`",
    flagged: false,
    why: "a colon-separated storage key",
  },
  {
    code: "import { callTransferId } from '../../lib/id'\nexport const transferId = callTransferId()",
    flagged: false,
    why: "the named helper from the id owner",
  },
  {
    code: "export const query = (id: string) => sql`SELECT ${randomUUID()} WHERE id = ${id}`",
    flagged: false,
    why: "a tagged template passes the token as a parameter, not as a prefixed string",
  },
]

test("flags ulid imports and prefixed ids minted inline", () => {
  const { actual, expected } = lintCases("no-inline-id-minting", CASES)

  expect(actual).toEqual(expected)
})
