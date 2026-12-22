CREATE TABLE IF NOT EXISTS commands (
 token_hash TEXT PRIMARY KEY,
 manager_hash TEXT NOT NULL UNIQUE,
 player_platform TEXT NOT NULL CHECK(player_platform IN ('epic','steam')),
 player_id TEXT NOT NULL,
 player_name TEXT NOT NULL,
 template TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','suspended','revoked')),
 state_reason TEXT NOT NULL DEFAULT '',
 suspended_until INTEGER,
 created_at INTEGER NOT NULL,
 last_used_at INTEGER,
 use_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, hits INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS usage_channels (
 token_hash TEXT NOT NULL REFERENCES commands(token_hash),
 reported_channel TEXT NOT NULL,
 count INTEGER NOT NULL DEFAULT 0,
 last_used_at INTEGER NOT NULL,
 PRIMARY KEY(token_hash, reported_channel)
);
CREATE TABLE IF NOT EXISTS observed_peaks (
 platform TEXT NOT NULL, player_id TEXT NOT NULL, playlist TEXT NOT NULL,
 peak_mmr INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(platform,player_id,playlist)
);
CREATE INDEX IF NOT EXISTS commands_player ON commands(player_platform,player_id);
