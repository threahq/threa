import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import type { Pool } from "pg"
import { setupTestDatabase, withTestTransaction } from "./setup"
import { listCustomEmojiEntries } from "../../src/features/emoji"

const MIGRATION_PATH = resolve(import.meta.dir, "../../src/db/migrations/20261205223508_custom_emoji_pack.sql")

describe("custom emoji pack migration", () => {
  let pool: Pool
  let migrationSql: string

  beforeAll(async () => {
    pool = await setupTestDatabase()
    migrationSql = await Bun.file(MIGRATION_PATH).text()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should give the emoji of an import that is still there its pack, and leave the others alone", async () => {
    await withTestTransaction(pool, async (client) => {
      const ws = "ws_pack_migration"
      const source = {
        kind: "github_folder",
        owner: "acme",
        repo: "emoji-pack",
        refAndPath: "main/packs/cats",
        ref: "main",
        path: "packs/cats",
      }
      await client.query(
        `INSERT INTO emoji_imports (id, workspace_id, created_by, source_url, source, status)
         VALUES ('emoji_import_1', $1, 'usr_x', 'https://github.com/acme/emoji-pack/tree/main/packs/cats', $2::jsonb, 'review')`,
        [ws, JSON.stringify(source)]
      )
      await client.query(
        `INSERT INTO emoji_import_items (emoji_id, workspace_id, import_id, position, source_ref, source_sha, name, status)
         VALUES
           ('custom_emoji_imported', $1, 'emoji_import_1', 0, 'packs/cats/kitty.png', 'sha_kitty', 'kitty', 'imported'),
           ('custom_emoji_staged', $1, 'emoji_import_1', 1, 'packs/cats/nod.png', 'sha_nod', 'nod', 'staged')`,
        [ws]
      )
      await client.query(
        `INSERT INTO custom_emojis (id, workspace_id, name, created_by)
         VALUES ('custom_emoji_imported', $1, 'kitty', 'usr_x'), ('custom_emoji_by_hand', $1, 'by_hand', 'usr_x')`,
        [ws]
      )

      await client.query(migrationSql)

      const files = await client.query<{ name: string; pack_file: string | null; pack_sha: string | null }>(
        `SELECT name, pack_file, pack_sha FROM custom_emojis WHERE workspace_id = $1 ORDER BY name`,
        [ws]
      )
      expect({
        packs: (await listCustomEmojiEntries(client, ws)).map((emoji) => [emoji.shortcode, emoji.pack]),
        files: files.rows,
      }).toEqual({
        packs: [
          ["by_hand", undefined],
          [
            "kitty",
            {
              url: "https://github.com/acme/emoji-pack/tree/main/packs/cats",
              repository: { owner: "acme", name: "emoji-pack", path: "packs/cats" },
            },
          ],
        ],
        files: [
          { name: "by_hand", pack_file: null, pack_sha: null },
          { name: "kitty", pack_file: "packs/cats/kitty.png", pack_sha: "sha_kitty" },
        ],
      })
    })
  })
})
