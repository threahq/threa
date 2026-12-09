import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "packages/memory/src/conversations/topic-heuristic.ts": {
    source: "export const topic = (message) => message.contentMarkdown.split(/[.!?\\n]/)[0]",
    rule: "threa/no-regex-over-content-markdown",
  },
  "apps/frontend/src/lib/stream-context/markdown-links.ts": {
    source:
      "const LINK_PATTERN = /\\[[^\\]]*\\]\\(([^)]+)\\)/g\nexport const links = (payload) => {\n  const markdown = payload.contentMarkdown ?? ''\n  return [...markdown.matchAll(LINK_PATTERN)]\n}",
    rule: "threa/no-regex-over-content-markdown",
  },
  "apps/backend/src/features/agents/context-bag/indent.ts": {
    source: "export const indent = (item) => item.contentMarkdown.replaceAll('\\n', '\\n  ')",
  },
  "apps/backend/src/features/agents/context-bag/deferred-topic.ts": {
    source:
      "// oxlint-disable-next-line threa/no-regex-over-content-markdown -- deferred\nexport const topic = (message) => message.contentMarkdown.split(/\\n/)[0]",
  },
  "packages/prosemirror/src/markdown-scan.ts": {
    source: "export const lines = (message) => message.contentMarkdown.split(/\\n/)",
  },
  "packages/cli/src/commands/body-preview.ts": {
    source: "export const flat = (m) => (m.contentMarkdown ?? '').replace(/\\s+/g, ' ')",
  },
  "apps/backend/src/features/messaging/markdown-shape.test.ts": {
    source: "export const lines = (message) => message.contentMarkdown.split(/\\n/)",
  },
  "apps/backend/src/features/commands/kick-command.ts": {
    source: "export const slugOf = (node) => node.attrs?.slug",
    rule: "threa/mention-identity-by-id",
  },
  "apps/memory/src/ingest/mention-labels.ts": {
    source: "export const label = (node) => {\n  const { slug } = node.attrs\n  return slug\n}",
    rule: "threa/mention-identity-by-id",
  },
  "packages/agent-runtime/src/tools/stream-by-slug.ts": {
    source: "export const find = (db, ws, slug) => StreamRepository.findBySlug(db, ws, slug)",
    rule: "threa/mention-identity-by-id",
  },
  "apps/backend/src/features/mentions/slug-resolver.ts": {
    source: "export const find = (db, ws, slugs) => UserRepository.findBySlugs(db, ws, slugs)",
  },
  "apps/backend/src/features/commands/kick-command.test.ts": {
    source: "export const slugOf = (node) => node.attrs?.slug",
  },
  "apps/frontend/src/components/mention-label.tsx": {
    source: "export const label = (node) => node.attrs?.slug",
  },
} satisfies Record<string, OxlintFixtureCase>
