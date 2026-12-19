import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import type { Pool } from "pg"
import { setupIsolatedTestDatabase } from "./setup"

const MIGRATION_PATH = resolve(import.meta.dir, "../../src/db/migrations/20261218220732_model_ids.sql")
const WS = "ws_model_ids"

describe("model ids migration", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("model_ids")
    pool = isolated.pool
    cleanup = isolated.cleanup
  }, 30_000)

  afterAll(async () => cleanup?.())

  test("rewrites stored routes to model ids, idempotently, and leaves other values alone", async () => {
    await pool.query(
      `INSERT INTO personas (id, workspace_id, slug, name, model, escalation_model, managed_by) VALUES
         ('persona_or', $1, 'or', 'Or', 'openrouter:anthropic/claude-haiku-5.5', 'openrouter:openai/gpt-6.1-terra', 'workspace'),
         ('persona_subq', $1, 'subq', 'Subq', 'subq:subq-savant-1.4', NULL, 'workspace'),
         ('persona_id', $1, 'id', 'Id', 'openai/gpt-6-luna', NULL, 'workspace')`,
      [WS]
    )
    await pool.query(
      `INSERT INTO subagent_runs
         (id, workspace_id, parent_stream_id, scope_stream_id, card_event_id, thread_stream_id, persona_id, model, created_by, title, brief)
       VALUES ('sub_1', $1, 'stream_p', 'stream_s', 'evt_1', 'stream_t', 'persona_or', 'openrouter:openai/gpt-6.1-terra', 'usr_1', 't', 'b')`,
      [WS]
    )
    await pool.query(
      `INSERT INTO voice_sessions (id, workspace_id, user_id, model, provider, region, expires_at) VALUES
         ('voice_1', $1, 'usr_1', 'elevenlabs:scribe-v2-realtime', 'elevenlabs', 'us', NOW()),
         ('voice_2', $1, 'usr_1', 'deepgram:nova-3', 'deepgram', 'us', NOW())`,
      [WS]
    )
    await pool.query(
      `INSERT INTO workspace_setting_overrides (workspace_id, key, value) VALUES
         ($1, 'subagentModels', '["openrouter:openai/gpt-6.1-terra", "anthropic/claude-sonnet-5.5", "subq:subq-savant-1.4"]'),
         ($1, 'memoLanguage', '"openrouter:not-a-model"')`,
      [WS]
    )
    await pool.query(
      `INSERT INTO user_preference_overrides (workspace_id, user_id, key, value) VALUES
         ($1, 'usr_1', 'subagentModels', '["openrouter:anthropic/claude-sonnet-5.5"]'),
         ($1, 'usr_1', 'voiceTranscriptionModel', '"deepgram:nova-3"'),
         ($1, 'usr_2', 'voiceTranscriptionModel', 'null')`,
      [WS]
    )
    await pool.query(
      `INSERT INTO agent_config_overrides (id, workspace_id, agent_id, patch) VALUES
         ('aco_1', $1, 'persona_ariadne', '{"model": "openrouter:anthropic/claude-haiku-5.5", "escalationModel": null, "name": "A"}'),
         ('aco_2', $1, 'persona_other', '{"name": "B"}')`,
      [WS]
    )
    await pool.query(
      `INSERT INTO persona_config_drafts (id, workspace_id, agent_id, created_by, patch) VALUES
         ('pcd_1', $1, 'persona_or', 'usr_1', '{"escalationModel": "openrouter:openai/gpt-6.1-terra"}')`,
      [WS]
    )
    await pool.query(
      `INSERT INTO ai_usage_records (id, workspace_id, function_id, model, provider, total_tokens, cost_usd) VALUES
         ('usage_subq', $1, 'companion', 'subq-savant-1.4', 'subq', 1, 0),
         ('usage_voice', $1, 'voice', 'scribe-v2-realtime', 'elevenlabs', 1, 0),
         ('usage_or', $1, 'companion', 'anthropic/claude-haiku-5.5', 'openrouter', 1, 0)`,
      [WS]
    )

    const migrationSql = await Bun.file(MIGRATION_PATH).text()
    await pool.query(migrationSql)
    await pool.query(migrationSql)

    const personas = await pool.query(
      `SELECT id, model, escalation_model FROM personas WHERE workspace_id = $1 ORDER BY id`,
      [WS]
    )
    expect(personas.rows).toEqual([
      { id: "persona_id", model: "openai/gpt-6-luna", escalation_model: null },
      { id: "persona_or", model: "anthropic/claude-haiku-5.5", escalation_model: "openai/gpt-6.1-terra" },
      { id: "persona_subq", model: "subq/subq-savant-1.4", escalation_model: null },
    ])

    const runs = await pool.query(`SELECT model FROM subagent_runs WHERE workspace_id = $1`, [WS])
    expect(runs.rows).toEqual([{ model: "openai/gpt-6.1-terra" }])

    const voice = await pool.query(
      `SELECT id, model, provider FROM voice_sessions WHERE workspace_id = $1 ORDER BY id`,
      [WS]
    )
    expect(voice.rows).toEqual([
      { id: "voice_1", model: "elevenlabs/scribe-v2-realtime", provider: "elevenlabs" },
      { id: "voice_2", model: "deepgram/nova-3", provider: "deepgram" },
    ])

    const settings = await pool.query(
      `SELECT key, value FROM workspace_setting_overrides WHERE workspace_id = $1 ORDER BY key`,
      [WS]
    )
    expect(settings.rows).toEqual([
      { key: "memoLanguage", value: "openrouter:not-a-model" },
      { key: "subagentModels", value: ["openai/gpt-6.1-terra", "anthropic/claude-sonnet-5.5", "subq/subq-savant-1.4"] },
    ])

    const prefs = await pool.query(
      `SELECT user_id, key, value FROM user_preference_overrides WHERE workspace_id = $1 ORDER BY user_id, key`,
      [WS]
    )
    expect(prefs.rows).toEqual([
      { user_id: "usr_1", key: "subagentModels", value: ["anthropic/claude-sonnet-5.5"] },
      { user_id: "usr_1", key: "voiceTranscriptionModel", value: "deepgram/nova-3" },
      { user_id: "usr_2", key: "voiceTranscriptionModel", value: null },
    ])

    const overrides = await pool.query(
      `SELECT id, patch FROM agent_config_overrides WHERE workspace_id = $1 ORDER BY id`,
      [WS]
    )
    expect(overrides.rows).toEqual([
      { id: "aco_1", patch: { model: "anthropic/claude-haiku-5.5", escalationModel: null, name: "A" } },
      { id: "aco_2", patch: { name: "B" } },
    ])

    const usage = await pool.query(`SELECT id, model FROM ai_usage_records WHERE workspace_id = $1 ORDER BY id`, [WS])
    expect(usage.rows).toEqual([
      { id: "usage_or", model: "anthropic/claude-haiku-5.5" },
      { id: "usage_subq", model: "subq/subq-savant-1.4" },
      { id: "usage_voice", model: "elevenlabs/scribe-v2-realtime" },
    ])

    const drafts = await pool.query(`SELECT patch FROM persona_config_drafts WHERE workspace_id = $1`, [WS])
    expect(drafts.rows).toEqual([{ patch: { escalationModel: "openai/gpt-6.1-terra" } }])
  })
})
