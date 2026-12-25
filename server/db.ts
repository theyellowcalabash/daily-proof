import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';

export type DB = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar TEXT,
  welcomed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL,
  late_days INTEGER NOT NULL DEFAULT 2,
  invite_code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS memberships (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  joined_on TEXT NOT NULL,
  left_on TEXT,
  PRIMARY KEY (group_id, user_id)
) STRICT;
CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id);

CREATE TABLE IF NOT EXISTS nominations (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  plan TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS nominations_month ON nominations(group_id, month);

CREATE TABLE IF NOT EXISTS votes (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nomination_id TEXT NOT NULL REFERENCES nominations(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, month, user_id)
) STRICT;

-- Months an admin has reopened after they began. These wait for an admin to close voting.
CREATE TABLE IF NOT EXISTS manual_months (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  PRIMARY KEY (group_id, month)
) STRICT;

CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  nomination_id TEXT NOT NULL REFERENCES nominations(id),
  starts_on TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (group_id, month)
) STRICT;

CREATE TABLE IF NOT EXISTS challenge_days (
  challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  exercise_id TEXT NOT NULL,
  goal TEXT NOT NULL,
  PRIMARY KEY (challenge_id, date)
) STRICT;

CREATE TABLE IF NOT EXISTS completions (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  note TEXT,
  logged_at INTEGER NOT NULL,          -- when the person claimed the day
  requested INTEGER NOT NULL DEFAULT 0, -- they asked for someone to verify it
  done_at INTEGER,                      -- null while waiting for verification
  video TEXT,
  video_type TEXT,
  video_ready INTEGER NOT NULL DEFAULT 0, -- 1 once compressed, or when compression is off
  verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  celebrated INTEGER NOT NULL DEFAULT 0,
  UNIQUE (group_id, user_id, date)
) STRICT;
CREATE INDEX IF NOT EXISTS completions_date ON completions(group_id, date);
CREATE INDEX IF NOT EXISTS completions_verifier ON completions(group_id, verified_by);
`;

export function openDb(file: string): DB {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}

export const newId = (): string => randomBytes(12).toString('base64url');

/** Ten characters without look-alikes (no 0/O, 1/I/L), about 49 bits. */
export function newInviteCode(): string {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  let code = '';
  while (code.length < 10) {
    for (const b of randomBytes(16)) if (b < 248 && code.length < 10) code += alphabet[b % 31];
  }
  return code;
}
