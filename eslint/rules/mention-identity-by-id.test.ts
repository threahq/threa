import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  { code: "const slug = node.attrs?.slug", flagged: true, why: "attrs.slug through an optional chain" },
  { code: "const slug = node.attrs['slug']", flagged: true, why: "a computed string key" },
  { code: "const attrs = node.attrs\nconst slug = attrs.slug", flagged: true, why: "attrs bound to a local first" },
  { code: "const { id, slug } = node.attrs", flagged: true, why: "destructuring slug out of attrs" },
  { code: "const { attrs: { slug } } = node", flagged: true, why: "nested destructuring through attrs" },
  {
    code: "const { attrs: { slug: label = '' } = {} } = node",
    flagged: true,
    why: "nested destructuring with a rename and defaults",
  },
  {
    code: "const users = await UserRepository.findBySlugs(db, workspaceId, slugs)",
    flagged: true,
    why: "a user lookup by slug (#1139's /invite)",
  },
  {
    code: "const stream = await StreamRepository.findBySlug(db, workspaceId, slug)",
    flagged: true,
    why: "a stream lookup by slug",
  },
  {
    code: "const persona = await PersonaRepository.findBySlug(pool, slug, workspaceId)",
    flagged: true,
    why: "a persona lookup by slug",
  },
  { code: "const bots = await BotRepository?.findBySlugs(db, ws, slugs)", flagged: true, why: "an optional call" },
  {
    code: "import { collectMentionSlugs } from '@threahq/prosemirror'",
    flagged: true,
    why: "the sanctioned slug reader",
  },
  {
    code: "import { collectMentionActorRefs } from '@threahq/prosemirror'",
    flagged: false,
    why: "the id-keyed reader",
  },
  { code: "const id = node.attrs?.id", flagged: false, why: "reading the id" },
  { code: "const slug = stream.slug", flagged: false, why: "an entity's own slug, not a node's attrs" },
  { code: "const { slug } = workspace", flagged: false, why: "destructuring slug from a non-attrs object" },
  {
    code: "const workspace = await WorkspaceRepository.findBySlug(pool, slug)",
    flagged: false,
    why: "a workspace route lookup",
  },
  { code: "const users = await UserRepository.findByIds(db, ws, ids)", flagged: false, why: "a lookup by id" },
  {
    code: "import { collectMentionSlugs } from './local-helpers'",
    flagged: false,
    why: "a same-named local helper",
  },
]

test("flags slug reads on mention nodes and slug-keyed actor lookups", () => {
  const { actual, expected } = lintCases("mention-identity-by-id", CASES)

  expect(actual).toEqual(expected)
})
