-- Memory's tables as Threa's legacy migrations leave them. Every host runs this file. On Threa it changes nothing:
-- each statement is guarded by name, so it neither recreates nor redefines an object that already exists.
-- schema-agreement.test.ts holds the result equal to Threa's; migration-idempotency.test.ts holds it a no-op there.

CREATE EXTENSION IF NOT EXISTS vector;

DO $baseline$
BEGIN
  IF to_regprocedure('public.text_search_config(text)') IS NULL THEN
    CREATE FUNCTION public.text_search_config(name TEXT) RETURNS regconfig
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT ('pg_catalog.' || COALESCE(name, 'english'))::regconfig
$fn$;
  END IF;

  IF to_regprocedure('public.bump_conversation_version()') IS NULL THEN
    CREATE FUNCTION public.bump_conversation_version()
    RETURNS TRIGGER
    LANGUAGE plpgsql
    AS $fn$
BEGIN
  IF NEW.origin_workspace_id IS NULL THEN
    NEW.version := OLD.version + CASE
      WHEN (OLD.topic_summary, OLD.topic_summary_source, OLD.topic_summary_revision,
            OLD.topic_summary_shared_root_stream_id, OLD.summary, OLD.summary_shared_root_stream_id,
            OLD.status, OLD.message_ids, OLD.secondary_message_ids, OLD.participant_ids,
            OLD.last_activity_at, OLD.completeness_score, OLD.confidence)
        IS DISTINCT FROM (NEW.topic_summary, NEW.topic_summary_source, NEW.topic_summary_revision,
            NEW.topic_summary_shared_root_stream_id, NEW.summary, NEW.summary_shared_root_stream_id,
            NEW.status, NEW.message_ids, NEW.secondary_message_ids, NEW.participant_ids,
            NEW.last_activity_at, NEW.completeness_score, NEW.confidence)
      THEN 1 ELSE 0 END;
  END IF;
  RETURN NEW;
END;
$fn$;
  END IF;
END
$baseline$;

CREATE TABLE IF NOT EXISTS conversations (
    id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    message_ids TEXT[] NOT NULL DEFAULT '{}',
    participant_ids TEXT[] NOT NULL DEFAULT '{}',
    topic_summary TEXT,
    completeness_score INTEGER NOT NULL DEFAULT 1,
    confidence REAL NOT NULL DEFAULT 0.5,
    status TEXT NOT NULL DEFAULT 'active',
    parent_conversation_id TEXT,
    last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    secondary_message_ids TEXT[] NOT NULL DEFAULT '{}',
    status_locked_by_user BOOLEAN NOT NULL DEFAULT FALSE,
    summary TEXT,
    topic_summary_source TEXT,
    topic_summary_revision INTEGER NOT NULL DEFAULT 0,
    topic_summary_updated_by_user_id TEXT,
    embedding vector(1536),
    embedding_source_hash TEXT,
    version INTEGER NOT NULL DEFAULT 0,
    origin_workspace_id TEXT,
    topic_summary_shared_root_stream_id TEXT,
    summary_shared_root_stream_id TEXT,
    CONSTRAINT conversations_pkey PRIMARY KEY (workspace_id, id),
    CONSTRAINT conversations_completeness_score_check CHECK (completeness_score >= 1 AND completeness_score <= 7),
    CONSTRAINT conversations_confidence_check CHECK (confidence >= 0.0 AND confidence <= 1.0)
);

CREATE TABLE IF NOT EXISTS memo_pending_items (
    id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    item_type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    classified_fingerprint TEXT,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 0,
    read_through TIMESTAMPTZ,
    CONSTRAINT memo_pending_items_pkey PRIMARY KEY (id),
    CONSTRAINT memo_pending_items_workspace_id_item_type_item_id_key UNIQUE (workspace_id, item_type, item_id)
);

CREATE TABLE IF NOT EXISTS memo_stream_state (
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    last_processed_at TIMESTAMPTZ,
    last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    batch_claim_token TEXT,
    batch_claim_expires_at TIMESTAMPTZ,
    CONSTRAINT memo_stream_state_pkey PRIMARY KEY (workspace_id, stream_id)
);

CREATE TABLE IF NOT EXISTS memos (
    id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    memo_type TEXT NOT NULL,
    source_message_id TEXT,
    source_conversation_id TEXT,
    title TEXT NOT NULL,
    abstract TEXT NOT NULL,
    key_points TEXT[] NOT NULL DEFAULT '{}',
    source_message_ids TEXT[] NOT NULL,
    participant_ids TEXT[] NOT NULL,
    knowledge_type TEXT NOT NULL,
    tags TEXT[] NOT NULL DEFAULT '{}',
    embedding vector(1536),
    parent_memo_id TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    version INTEGER NOT NULL DEFAULT 1,
    revision_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    archived_at TIMESTAMPTZ,
    authored_by_kind TEXT NOT NULL DEFAULT 'pipeline',
    source_session_id TEXT,
    scope TEXT NOT NULL DEFAULT 'workspace',
    scope_user_id TEXT,
    card_version INTEGER NOT NULL DEFAULT 1,
    search_config TEXT,
    source_stream_ids TEXT[],
    requires_browse BOOLEAN NOT NULL DEFAULT FALSE,
    shared_root_stream_id TEXT,
    origin_workspace_id TEXT,
    superseded_by_memo_id TEXT,
    earliest_source_at TIMESTAMPTZ,
    latest_source_at TIMESTAMPTZ,
    CONSTRAINT memos_pkey PRIMARY KEY (workspace_id, id),
    CONSTRAINT memo_scope_owner CHECK (
        (scope = 'user' AND scope_user_id IS NOT NULL) OR (scope <> 'user' AND scope_user_id IS NULL)
    ),
    CONSTRAINT memo_type_source CHECK (
        (memo_type = 'message' AND source_message_id IS NOT NULL)
        OR (memo_type = 'conversation' AND source_conversation_id IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS message_conversation_state (
    message_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    state TEXT NOT NULL,
    settled_by TEXT,
    settled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT message_conversation_state_pkey PRIMARY KEY (workspace_id, message_id)
);

-- CREATE INDEX IF NOT EXISTS takes a ShareLock on its table before it checks the name, which would queue every write
-- to these tables on a live database behind this file's transaction. The to_regclass guard takes no lock.
DO $baseline$
BEGIN
  IF to_regclass('public.idx_conversations_embedding') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_embedding ON conversations
        USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
  END IF;
  IF to_regclass('public.idx_conversations_messages') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_messages ON conversations USING gin (message_ids);
  END IF;
  IF to_regclass('public.idx_conversations_parent') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_parent ON conversations (parent_conversation_id)
        WHERE parent_conversation_id IS NOT NULL;
  END IF;
  IF to_regclass('public.idx_conversations_participants') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_participants ON conversations USING gin (participant_ids);
  END IF;
  IF to_regclass('public.idx_conversations_secondary_messages') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_secondary_messages ON conversations USING gin (secondary_message_ids);
  END IF;
  IF to_regclass('public.idx_conversations_stalled') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_stalled ON conversations (workspace_id, status, last_activity_at)
        WHERE status IN ('active', 'stalled');
  END IF;
  IF to_regclass('public.idx_conversations_stream') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_stream ON conversations (stream_id);
  END IF;
  IF to_regclass('public.idx_conversations_stream_active') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_stream_active ON conversations (stream_id, status) WHERE status = 'active';
  END IF;
  IF to_regclass('public.idx_conversations_workspace') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_conversations_workspace ON conversations (workspace_id);
  END IF;

  IF to_regclass('public.idx_memos_embedding') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_embedding ON memos USING hnsw (embedding vector_cosine_ops);
  END IF;
  IF to_regclass('public.idx_memos_parent') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_parent ON memos (parent_memo_id) WHERE parent_memo_id IS NOT NULL;
  END IF;
  IF to_regclass('public.idx_memos_scope_user') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_scope_user ON memos (workspace_id, scope_user_id) WHERE scope = 'user';
  END IF;
  IF to_regclass('public.idx_memos_shared_root') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_shared_root ON memos (workspace_id, shared_root_stream_id)
        WHERE shared_root_stream_id IS NOT NULL;
  END IF;
  IF to_regclass('public.idx_memos_source_conversation') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_source_conversation ON memos (source_conversation_id)
        WHERE source_conversation_id IS NOT NULL;
  END IF;
  IF to_regclass('public.idx_memos_source_message') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_source_message ON memos (source_message_id) WHERE source_message_id IS NOT NULL;
  END IF;
  IF to_regclass('public.idx_memos_status') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_status ON memos (workspace_id, status) WHERE status = 'active';
  END IF;
  IF to_regclass('public.idx_memos_tags') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_tags ON memos USING gin (tags);
  END IF;
  IF to_regclass('public.idx_memos_type') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_type ON memos (workspace_id, memo_type);
  END IF;
  IF to_regclass('public.idx_memos_workspace') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_memos_workspace ON memos (workspace_id);
  END IF;

  IF to_regclass('public.idx_message_conversation_state_conversation') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_message_conversation_state_conversation ON message_conversation_state (conversation_id, state);
  END IF;
  IF to_regclass('public.idx_message_conversation_state_settling_age') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_message_conversation_state_settling_age ON message_conversation_state (created_at)
        WHERE state = 'settling';
  END IF;
  IF to_regclass('public.idx_message_conversation_state_stream') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_message_conversation_state_stream ON message_conversation_state (stream_id, state);
  END IF;

  IF to_regclass('public.idx_pending_unprocessed') IS NULL THEN
    CREATE INDEX IF NOT EXISTS idx_pending_unprocessed ON memo_pending_items (workspace_id, stream_id, queued_at)
        WHERE processed_at IS NULL;
  END IF;
END
$baseline$;

DO $baseline$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.conversations'::regclass AND tgname = 'bump_conversation_version' AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER bump_conversation_version
    BEFORE UPDATE ON public.conversations
    FOR EACH ROW
    EXECUTE FUNCTION public.bump_conversation_version();
  END IF;
END
$baseline$;
