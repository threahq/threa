DO $migration$
BEGIN
  IF to_regprocedure('public.messages_matching_search(text, tsquery)') IS NULL THEN
    CREATE FUNCTION public.messages_matching_search(p_workspace_id text, p_query tsquery) RETURNS SETOF text
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public ROWS 200 AS $fn$
  SELECT id FROM public.messages
  WHERE workspace_id = p_workspace_id AND deleted_at IS NULL AND search_vector @@ p_query
    AND (current_setting('role') <> 'threa_app' OR p_workspace_id = current_setting('app.workspace_id', true))
$fn$;
  END IF;
END
$migration$;
