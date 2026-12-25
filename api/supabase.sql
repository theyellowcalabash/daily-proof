-- The parts that only exist on Supabase. Runs after schema.sql, and is safe to run again.
-- PROJECT_URL is filled in by scripts/deploy.mjs.

-- Private video storage. There are no policies for it, so browsers can only use links the function gives out.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('videos', 'videos', FALSE, 52428800, ARRAY['video/mp4', 'video/quicktime', 'video/webm'])
ON CONFLICT (id) DO UPDATE SET public = FALSE, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Live updates: someone may listen to "group:<id>" only while they are in that group.
CREATE OR REPLACE FUNCTION app.can_hear(topic TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM app.memberships m WHERE 'group:' || m.group_id = topic AND m.user_id = auth.uid()::text AND m.left_on IS NULL)
$$;
REVOKE ALL ON SCHEMA app FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA app TO authenticated; -- to call can_hear, which is all this allows
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app.can_hear FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app.can_hear TO authenticated;
DROP POLICY IF EXISTS "members hear their group" ON realtime.messages;
CREATE POLICY "members hear their group" ON realtime.messages FOR SELECT TO authenticated USING (app.can_hear((SELECT realtime.topic())));

-- Every day, delete videos that are past their date.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
SELECT cron.schedule('delete-old-videos', '23 3 * * *', $$ SELECT net.http_post(url := 'PROJECT_URL/functions/v1/api/cleanup', timeout_milliseconds := 30000) $$);
