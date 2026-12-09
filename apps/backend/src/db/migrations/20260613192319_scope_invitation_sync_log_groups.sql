
UPDATE sync_log
SET groups = ARRAY['permission:members:write']
WHERE event_type IN (
    'invitation:sent',
    'invitation:accepted',
    'invitation:revoked',
    'invitation:link-created',
    'invitation:link-claimed'
  )
  AND groups = ARRAY['workspace']::text[];
