import { describe, test } from "bun:test"
import { RuleTester, type Linter, type Rule } from "eslint"
import tsParser from "@typescript-eslint/parser"
import threaPlugin from "../threa-plugin.js"

const rule = threaPlugin.rules!["timestamp-predicates"] as Rule.RuleModule

RuleTester.describe = describe as unknown as typeof RuleTester.describe
RuleTester.it = test as unknown as typeof RuleTester.it

const ruleTester = new RuleTester({
  languageOptions: { parser: tsParser as Linter.Parser, ecmaVersion: "latest", sourceType: "module" },
})

const sqlTag = (body: string, setup = "") => `${setup}const query = sql\`${body}\``
const equality = { messageId: "equality" }
const keyset = { messageId: "keyset" }

ruleTester.run("timestamp-predicates", rule, {
  valid: [
    {
      name: "a SET assignment of a timestamp is a write, not a predicate",
      code: sqlTag("UPDATE drafts SET updated_at = ${now}, body = ${body} WHERE id = ${id} AND workspace_id = ${ws}"),
    },
    {
      name: "compare-and-swap on an integer version column",
      code: sqlTag("UPDATE scheduled_messages SET body = ${body} WHERE id = ${id} AND version = ${expected}"),
    },
    {
      name: "a range bound on a timestamp is not equality",
      code: sqlTag("SELECT id FROM messages WHERE created_at < ${before} AND workspace_id = ${ws}"),
    },
    { name: "IS NULL on a timestamp", code: sqlTag("SELECT id FROM messages WHERE deleted_at IS NULL") },
    {
      name: "equality in the select list is not a condition",
      code: sqlTag("SELECT created_at = ${seen} AS unchanged FROM messages WHERE id = ${id}"),
    },
    {
      name: "keyset bound from KeysetCursor.at, KEYSET_EPOCH when there is no cursor",
      code: sqlTag(
        "SELECT id FROM events WHERE (${cursor === undefined} OR (occurred_at, id) < (${cursor?.at ?? KEYSET_EPOCH}::timestamptz, ${cursor?.id ?? ''}::text))"
      ),
    },
    {
      name: "keyset bound from a plain cursor.at",
      code: sqlTag("SELECT id FROM events WHERE (occurred_at, id) > (${cursor.at}::timestamptz, ${cursor.id})"),
    },
    {
      name: "keyset bound through a same-file const that resolves to cursor.at",
      code: sqlTag(
        "SELECT id FROM events WHERE (occurred_at, id) < (${at}::timestamptz, ${id})",
        "const at = cursor?.at ?? KEYSET_EPOCH\n"
      ),
    },
    {
      name: "keyset bound from a subquery over the cursor row",
      code: sqlTag(
        "SELECT id FROM saved s WHERE (s.created_at, s.id) < (SELECT created_at, id FROM saved WHERE id = ${cursor})"
      ),
    },
    {
      name: "keyset bound from another table's columns stays in Postgres",
      code: sqlTag(
        "SELECT m.id FROM messages m JOIN marks c ON c.id = ${id} WHERE (m.created_at, m.id) > (c.created_at, c.id)"
      ),
    },
    {
      name: "a keyset over a non-timestamp column",
      code: sqlTag("SELECT id FROM events WHERE (sequence, id) > (${cursor.sequence}, ${cursor.id})"),
    },
    {
      name: "a function's argument list is not a row value",
      code: sqlTag("SELECT id FROM messages WHERE GREATEST(edited_at, created_at) < (${before})"),
    },
  ],
  invalid: [
    {
      name: "the #1374 timestamp compare-and-swap",
      code: sqlTag("UPDATE drafts SET body = ${body} WHERE id = ${id} AND updated_at = ${expectedUpdatedAt}"),
      errors: [equality],
    },
    {
      name: "IS NOT DISTINCT FROM a placeholder",
      code: sqlTag("SELECT id FROM drafts WHERE id = ${id} AND updated_at IS NOT DISTINCT FROM ${seen}"),
      errors: [equality],
    },
    {
      name: "placeholder on the left, with a cast",
      code: sqlTag("SELECT id FROM drafts WHERE ${seen}::timestamptz = d.updated_at"),
      errors: [equality],
    },
    {
      name: "inside a nested OR group",
      code: sqlTag("SELECT id FROM drafts WHERE id = ${id} AND (status = 'x' OR (deleted_at = ${d}))"),
      errors: [equality],
    },
    {
      name: "ON CONFLICT … DO UPDATE … WHERE against EXCLUDED",
      code: sqlTag(
        "INSERT INTO drafts (id, body, updated_at) VALUES (${id}, ${body}, ${now}) ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body WHERE drafts.updated_at = EXCLUDED.updated_at"
      ),
      errors: [equality],
    },
    {
      name: "a join on two timestamp columns",
      code: sqlTag("SELECT a.id FROM drafts a JOIN snapshots b ON a.updated_at = b.captured_at WHERE a.id = ${id}"),
      errors: [equality],
    },
    {
      name: "a string statement with a positional placeholder",
      code: 'const query = "SELECT id FROM drafts WHERE updated_at = $1"',
      errors: [equality],
    },
    {
      name: "a multi-digit positional placeholder, with a cast",
      code: 'const query = "UPDATE drafts SET body = $3 WHERE id = $2 AND updated_at = $14::timestamptz"',
      errors: [equality],
    },
    {
      name: "a ROW(...) keyset bound",
      code: sqlTag("SELECT id FROM sessions WHERE ROW(created_at, id) < ROW(${cursor.createdAt}, ${cursor.id})"),
      errors: [keyset],
    },
    {
      name: "a Date cursor in a DESC keyset",
      code: sqlTag(
        "SELECT id FROM sessions WHERE (created_at, id) < (${cursor?.createdAt ?? null}, ${cursor?.id ?? null})"
      ),
      errors: [keyset],
    },
    {
      name: "a Date with an epoch fallback, cast to timestamptz",
      code: sqlTag(
        "SELECT a.id FROM attachments a WHERE (a.created_at, a.id) < (${cursorCreatedAt ?? new Date(0)}::timestamptz, ${cursorId}::text)"
      ),
      errors: [keyset],
    },
    {
      name: "an ASC keyset with >=",
      code: sqlTag(
        "SELECT id FROM members WHERE (joined_at, member_id) >= (${options.cursorJoinedAt}, ${options.cursorMemberId})"
      ),
      errors: [keyset],
    },
    {
      name: "an interpolated comparison operator",
      code: sqlTag(
        "SELECT id FROM outcomes o WHERE (o.occurs_at, o.id) ${comparison} (${cursor.occursAt}, ${cursor.id})"
      ),
      errors: [keyset],
    },
    {
      name: "a same-file const that resolves to a Date",
      code: sqlTag(
        "SELECT id FROM events WHERE (occurred_at, id) < (${bound}, ${id})",
        "const bound = cursor.occurredAt\n"
      ),
      errors: [keyset],
    },
    {
      name: "a string statement with positional keyset bounds",
      code: 'const query = "SELECT id FROM events WHERE (occurred_at, id) > ($2, $3)"',
      errors: [keyset],
    },
  ],
})
