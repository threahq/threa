import { listEmojis } from "../ops"
import { EMOJI_TYPE_FILTERS } from "../tools/constants"
import { enumFlag, intFlag, renderList, stringFlag, type NounSpec, type VerbSpec } from "../output"

const listVerb: VerbSpec = {
  name: "list",
  summary: "List the emoji this workspace offers, native and custom",
  usage: "threa emoji list [--type all|native|custom] [--query q] [--after cursor] [--limit n]",
  help:
    "threa emoji list [flags]\n\n" +
    "List the emoji this workspace offers, ordered by shortcode. Write an entry's shortcode (`:name:`) in " +
    "message text to use it. Custom emoji are the workspace's own uploads.\n\n" +
    "Flags:\n" +
    "  --type t     all (default), native, or custom\n" +
    "  --query q    match shortcodes, aliases and search keywords, with or without colons\n" +
    "  --after c    pagination cursor from a previous response\n" +
    "  --limit n    max results, <= 200 (default 50)\n" +
    "  --json       force JSON output\n" +
    "  --help       show this help",
  options: {
    type: { type: "string" },
    query: { type: "string" },
    after: { type: "string" },
    limit: { type: "string" },
  },
  run: (ctx, _positionals, values) =>
    listEmojis(ctx.client, {
      type: enumFlag(values, "type", EMOJI_TYPE_FILTERS),
      query: stringFlag(values, "query"),
      after: stringFlag(values, "after"),
      limit: intFlag(values, "limit"),
    }),
  render: (payload) =>
    renderList<{ shortcode?: string; type?: string; emoji?: string }>(
      payload,
      (e) => [e.shortcode ?? "?", e.emoji, e.type].filter(Boolean).join("  "),
      { empty: "(no emoji)", cursorFlag: "after" }
    ),
}

export const emojiNoun: NounSpec = {
  name: "emoji",
  summary: "List native and custom emoji",
  verbs: [listVerb],
}
