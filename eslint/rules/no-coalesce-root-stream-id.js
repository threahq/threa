import { cleanSqlText } from "../lib/sql.js"

const COALESCED_ROOT = /\bCOALESCE\s*\(\s*(?:\w+\s*\.\s*)?root_stream_id\b/i

export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "SQL resolves a stream's root with CASE, never COALESCE over root_stream_id, so the join stays an index condition under row-level security (INV-73)",
    },
    schema: [],
    messages: {
      coalescedRoot:
        "COALESCE over root_stream_id can't be an index condition under row-level security (INV-73): the planner counts COALESCE as leaky, so a join on it scans the joined table once per outer row. Write `CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END`.",
    },
  },
  create(context) {
    const check = (node, text) => {
      if (COALESCED_ROOT.test(cleanSqlText(text))) context.report({ node, messageId: "coalescedRoot" })
    }
    return {
      TemplateLiteral(node) {
        check(node, node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join("x"))
      },
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value)
      },
    }
  },
}
