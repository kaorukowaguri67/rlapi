-- Baseline for fresh installations; existing production data is not rewritten.
CREATE TABLE IF NOT EXISTS players (     id INTEGER PRIMARY KEY AUTOINCREMENT,     platform TEXT NOT NULL,     player_id TEXT NOT NULL,     player_name TEXT,     added_at INTEGER NOT NULL DEFAULT (unixepoch()),     last_refreshed INTEGER DEFAULT 0,     UNIQUE(platform, player_id) );
CREATE TABLE IF NOT EXISTS rank_cache (     id INTEGER PRIMARY KEY AUTOINCREMENT,     platform TEXT NOT NULL,     player_id TEXT NOT NULL,     playlist TEXT NOT NULL,     rank_name TEXT,     division INTEGER,     mmr INTEGER,     updated_at INTEGER NOT NULL DEFAULT (unixepoch()),     UNIQUE(platform, player_id, playlist) );
CREATE TABLE IF NOT EXISTS service_auth (     id INTEGER PRIMARY KEY CHECK (id = 1),     refresh_token TEXT NOT NULL,     updated_at INTEGER DEFAULT (unixepoch()) , account_id TEXT, device_id TEXT, device_secret TEXT, epic_refresh_token TEXT, eos_refresh_token TEXT);
CREATE TABLE IF NOT EXISTS rank_peaks (     player_id TEXT NOT NULL,     playlist_id INTEGER NOT NULL,     peak_mmr REAL NOT NULL,     tier INTEGER NOT NULL,     division INTEGER NOT NULL,     season TEXT NOT NULL,     first_recorded_at TEXT NOT NULL,     PRIMARY KEY (player_id, playlist_id) );
CREATE TABLE IF NOT EXISTS auth_refresh_lock (
      id INTEGER PRIMARY KEY,
      locked_until INTEGER NOT NULL,
      lock_token TEXT NOT NULL
    );
CREATE TABLE IF NOT EXISTS mmr_history (id INTEGER PRIMARY KEY, player_id TEXT NOT NULL, playlist_id INTEGER NOT NULL, mmr INTEGER NOT NULL, observed_at INTEGER NOT NULL, raw_mmr REAL, tier INTEGER, division INTEGER, matches_played INTEGER, win_streak INTEGER, placement_matches INTEGER, season TEXT, mu REAL, sigma REAL, reward_level INTEGER, reward_wins INTEGER, last_confirmed_at INTEGER);
