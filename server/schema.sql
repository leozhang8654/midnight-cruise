-- Midnight Cruise run statistics (D1 / SQLite). Apply with:  npx wrangler d1 execute mc-stats --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS players (
  pid        TEXT PRIMARY KEY,           -- random id made in the player's browser
  pkey_hash  TEXT NOT NULL,              -- SHA-256 of the browser's delete key (the key itself is never stored)
  first_day  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  run_id       TEXT PRIMARY KEY,
  pid          TEXT NOT NULL,
  day          TEXT NOT NULL,            -- UTC date, stamped here (the browser sends no clock time)
  schema_ver   INTEGER, game_rev INTEGER, build TEXT, dda_ver INTEGER, tester INTEGER,
  site TEXT, device TEXT, input TEXT, fps_avg REAL, fps_p5 INTEGER, render_tier INTEGER,
  run_index INTEGER, gap_s REAL, start_lv INTEGER, end_lv INTEGER, duration_s REAL, score INTEGER, end_cause TEXT,
  rewinds INTEGER, overs INTEGER, lives_left INTEGER,
  survey_shown INTEGER, difficulty INTEGER, next_pref TEXT,
  body TEXT                              -- stats, metrics, timeline, dda_log as JSON
);
CREATE INDEX IF NOT EXISTS runs_pid ON runs (pid);
CREATE INDEX IF NOT EXISTS runs_day ON runs (day);
