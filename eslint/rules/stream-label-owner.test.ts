import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "export const peer = (streamId, dmPeers) => dmPeers.find((p) => p.streamId === streamId)?.userId",
    flagged: true,
    why: "the stream-pane peer lookup by stream id",
  },
  {
    code: "export const peer = (streamId, store) => store.dmPeers.find(({ streamId: id }) => id === streamId)",
    flagged: true,
    why: "a member receiver with a destructured predicate",
  },
  {
    code: "export const peer = (streamId, idbDmPeers) => idbDmPeers?.find((p) => p.streamId === streamId)",
    flagged: true,
    why: "a renamed peer array behind optional chaining",
  },
  {
    code: "export const dm = (userId, idbDmPeers) => idbDmPeers.find((p) => p.userId === userId)?.streamId",
    flagged: false,
    why: "the reverse lookup from a user to their DM stream",
  },
  {
    code: "export const peer = (streamId, dmPeers) => findDmPeerUserId(streamId, dmPeers)",
    flagged: false,
    why: "the lib/streams helper",
  },
  {
    code: "export const tag = (t) => (t.slug ? `#${t.slug}` : (t.displayName ?? 'channel'))",
    flagged: true,
    why: "the message-event share label",
  },
  {
    code: "export const key = (a, b) => (a.slug ?? a.displayName ?? '').localeCompare(b.slug ?? b.displayName ?? '')",
    flagged: true,
    why: "the bot-channels sort key",
  },
  {
    code: "export const label = (g) => `Remove access to ${g.slug ? `#${g.slug}` : (g.displayName ?? 'this channel')}`",
    flagged: true,
    why: "a choice nested in a template literal",
  },
  {
    code: "export const name = (s) => (s.type === 'channel' ? s.slug : s.displayName)",
    flagged: true,
    why: "a type-switched pick",
  },
  {
    code: "export const name = (s, on) => on && (s.slug ?? s.displayName)",
    flagged: true,
    why: "a choice guarded by &&",
  },
  {
    code: "export const name = (s) => s?.slug ?? s?.displayName ?? ''",
    flagged: true,
    why: "optional-chained members",
  },
  {
    code: "export const keys = (s) => [s.slug ?? '', s.slug ? `#${s.slug}` : '', s.displayName ?? ''].filter(Boolean)",
    flagged: false,
    why: "separate search keywords, no choice between the fields",
  },
  {
    code: "export const pick = (row, on) => (on ? { slug: row.slug, displayName: row.displayName } : null)",
    flagged: false,
    why: "an object literal carries both fields without choosing",
  },
  {
    code: "export const name = (s) => streamBareName(s) ?? s.id",
    flagged: false,
    why: "the lib/streams bare-name helper",
  },
  {
    code: "export const name = (s) => getStreamName(s) ?? streamFallbackLabel(s.type, 'sidebar')",
    flagged: true,
    why: "getStreamName with a fallback tail is streamLabel",
  },
  {
    code: "export const name = (s) => s.displayName || streamFallbackLabel('scratchpad', 'sidebar')",
    flagged: true,
    why: "a displayName member with a fallback tail",
  },
  {
    code: "export const name = (s) => streamLabel(s) ?? streamFallbackLabel(s.type, 'generic')",
    flagged: true,
    why: "streamLabel is never null, so the tail is dead",
  },
  {
    code: "export function Row({ s }) { const current = s.displayName ?? null; const name = current || streamFallbackLabel('scratchpad', 'sidebar'); return name }",
    flagged: true,
    why: "the scratchpad-item intermediate variable",
  },
  {
    code: "export function Row({ s }) { const raw = getStreamName(s); const named = raw; return named ?? streamFallbackLabel(s.type, 'sidebar') }",
    flagged: true,
    why: "an alias of an alias",
  },
  {
    code: "export function Pane({ id }) { const name = useStreamName(ws, id); return name ?? streamFallbackLabel('doc', 'generic') }",
    flagged: false,
    why: "the id resolver may be null and takes a caller fallback",
  },
  {
    code: "export const title = (ws, id) => resolveStreamName(id, caches) ?? streamFallbackLabel('channel', 'sidebar')",
    flagged: false,
    why: "resolveStreamName by id stays legal",
  },
  {
    code: "export function Outer({ s }) { const name = s.displayName; return () => { const name = load(); return name ?? streamFallbackLabel('doc', 'generic') } }",
    flagged: false,
    why: "a same-named declarator in an enclosing function is not this one",
  },
]

test("flags hand-resolved stream labels and DM peer lookups outside lib/streams.ts", () => {
  const { actual, expected } = lintCases("stream-label-owner", CASES)

  expect(actual).toEqual(expected)
})
