CREATE TABLE IF NOT EXISTS stats_cache (
 platform TEXT NOT NULL CHECK(platform IN ('epic','steam')),
 player_id TEXT NOT NULL,
 payload TEXT NOT NULL,
 fetched_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 stale_until INTEGER NOT NULL,
 PRIMARY KEY(platform,player_id)
);
CREATE INDEX IF NOT EXISTS stats_cache_stale ON stats_cache(stale_until);
