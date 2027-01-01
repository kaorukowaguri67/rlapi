-- Additive, isolated Nightbot tables. No primary authentication or MMR tables are modified.
CREATE TABLE IF NOT EXISTS account_policy (
 platform TEXT NOT NULL, player_id TEXT NOT NULL,
 restricted INTEGER NOT NULL DEFAULT 0, vip INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(platform, player_id)
);
CREATE TABLE IF NOT EXISTS command_alias (
 token_hash TEXT PRIMARY KEY REFERENCES commands(token_hash),
 alias TEXT NOT NULL UNIQUE
);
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
, owner_token INTEGER NOT NULL DEFAULT 0 CHECK(owner_token IN (0,1)), usage_minute INTEGER, minute_hits INTEGER NOT NULL DEFAULT 0, last_channel TEXT, daily_limit INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS nightbot_classification_audit (
 id INTEGER PRIMARY KEY,
 token_hash TEXT NOT NULL,
 owner_token INTEGER NOT NULL,
 changed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nightbot_controls (
 id INTEGER PRIMARY KEY,
 generator INTEGER NOT NULL CHECK(generator IN (0,1)),
 personal INTEGER NOT NULL CHECK(personal IN (0,1)),
 public INTEGER NOT NULL CHECK(public IN (0,1)),
 emergency INTEGER NOT NULL CHECK(emergency IN (0,1)),
 changed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nightbot_credentials (
 id INTEGER PRIMARY KEY CHECK(id=1),
 ciphertext TEXT NOT NULL,
 updated_at INTEGER NOT NULL
, owner TEXT NOT NULL DEFAULT '', fence INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL DEFAULT 0, armed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS nightbot_request_nonces (nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS observed_peaks (
 platform TEXT NOT NULL, player_id TEXT NOT NULL, playlist TEXT NOT NULL,
 peak_mmr INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(platform,player_id,playlist)
);
CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, hits INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS stats_cache (
 platform TEXT NOT NULL CHECK(platform IN ('epic','steam')),
 player_id TEXT NOT NULL,
 payload TEXT NOT NULL,
 fetched_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 stale_until INTEGER NOT NULL,
 PRIMARY KEY(platform,player_id)
);
CREATE TABLE IF NOT EXISTS stats_refresh_leases (
 platform TEXT NOT NULL,
 player_id TEXT NOT NULL,
 owner TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 PRIMARY KEY(platform,player_id)
);
CREATE TABLE IF NOT EXISTS stats_upstream_slots (
 slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 0 AND 2),
 owner TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage_channels (
 token_hash TEXT NOT NULL REFERENCES commands(token_hash),
 reported_channel TEXT NOT NULL,
 count INTEGER NOT NULL DEFAULT 0,
 last_used_at INTEGER NOT NULL,
 PRIMARY KEY(token_hash, reported_channel)
);
CREATE INDEX IF NOT EXISTS commands_player ON commands(player_platform,player_id);
CREATE INDEX IF NOT EXISTS stats_cache_stale ON stats_cache(stale_until);
CREATE INDEX IF NOT EXISTS stats_refresh_leases_expiry ON stats_refresh_leases(expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS one_live_command ON commands(player_platform,lower(player_id)) WHERE state!='revoked';
CREATE INDEX IF NOT EXISTS nightbot_request_expiry ON nightbot_request_nonces(expires);

INSERT OR IGNORE INTO nightbot_credentials(id,ciphertext,updated_at) VALUES(1,'',0);
INSERT INTO nightbot_controls(generator,personal,public,emergency,changed_at) SELECT 0,0,0,1,0 WHERE NOT EXISTS(SELECT 1 FROM nightbot_controls);
