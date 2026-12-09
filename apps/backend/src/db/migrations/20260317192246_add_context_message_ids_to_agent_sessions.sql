
ALTER TABLE agent_sessions
ADD COLUMN IF NOT EXISTS context_message_ids TEXT[] NOT NULL DEFAULT '{}';

UPDATE agent_sessions AS s
SET context_message_ids = sub.ids
FROM (
  SELECT
    st.session_id,
    ARRAY(
      SELECT jsonb_array_elements_text(
        jsonb_path_query_array(st.content::jsonb, '$.messages[*].messageId')
      )
    ) AS ids
  FROM agent_session_steps st
  WHERE st.step_type = 'context_received'
    AND st.content IS NOT NULL
    AND st.content::text != ''
) sub
WHERE s.id = sub.session_id
  AND s.context_message_ids = '{}';
