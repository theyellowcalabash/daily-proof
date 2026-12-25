-- Everything lives in its own schema, which Supabase does not expose to browsers.
-- The only way in is the "api" function, so its rules can't be bypassed.
-- Safe to run again: it only adds what is missing.
CREATE SCHEMA IF NOT EXISTS app;
SET search_path TO app;

-- Times are milliseconds since 1970. Dates are 'YYYY-MM-DD' and months 'YYYY-MM' in the group's time zone.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, -- the same as the Supabase Auth id
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar TEXT, -- changes with every new picture, so browsers can keep each one
  welcomed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS avatars (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  jpeg TEXT NOT NULL -- base64
);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL,
  late_days INTEGER NOT NULL DEFAULT 2,
  invite_code TEXT NOT NULL UNIQUE,
  created_at DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  joined_on TEXT NOT NULL,
  left_on TEXT,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id);

CREATE TABLE IF NOT EXISTS nominations (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  plan TEXT NOT NULL,
  created_at DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS nominations_month ON nominations(group_id, month);

CREATE TABLE IF NOT EXISTS votes (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nomination_id TEXT NOT NULL REFERENCES nominations(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, month, user_id)
);

-- Months an admin has reopened after they began. These wait for an admin to close voting.
CREATE TABLE IF NOT EXISTS manual_months (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  PRIMARY KEY (group_id, month)
);

CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  nomination_id TEXT NOT NULL REFERENCES nominations(id),
  starts_on TEXT NOT NULL,
  created_at DOUBLE PRECISION NOT NULL,
  UNIQUE (group_id, month)
);

CREATE TABLE IF NOT EXISTS challenge_days (
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  goal TEXT NOT NULL,
  PRIMARY KEY (challenge_id, date)
);

-- Every file in video storage, including uploads that were never finished. The daily clean-up removes
-- a file once delete_after has passed, and the completion then simply forgets it.
CREATE TABLE IF NOT EXISTS videos (
  path TEXT PRIMARY KEY,
  bytes DOUBLE PRECISION NOT NULL,
  delete_after DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS videos_delete_after ON videos(delete_after);

CREATE TABLE IF NOT EXISTS completions (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  note TEXT,
  logged_at DOUBLE PRECISION NOT NULL,       -- when the person claimed the day
  requested BOOLEAN NOT NULL DEFAULT FALSE,  -- they asked for someone to verify it
  done_at DOUBLE PRECISION,                  -- null while waiting for verification
  by_video BOOLEAN NOT NULL DEFAULT FALSE,   -- stays true after the video itself is deleted
  video TEXT REFERENCES videos(path) ON DELETE SET NULL,
  verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  celebrated BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (group_id, user_id, date)
);
CREATE INDEX IF NOT EXISTS completions_date ON completions(group_id, date);
CREATE INDEX IF NOT EXISTS completions_verifier ON completions(group_id, verified_by);
CREATE INDEX IF NOT EXISTS completions_video ON completions(video);
