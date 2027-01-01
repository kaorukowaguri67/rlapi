-- Per-player distributed refresh lease. The owner token prevents a timed-out worker
-- from releasing a newer owner's lease.
CREATE TABLE IF NOT EXISTS stats_refresh_leases (
 platform TEXT NOT NULL,
 player_id TEXT NOT NULL,
 owner TEXT NOT NULL,
 expires_at INTEGER NOT NULL,
 PRIMARY KEY(platform,player_id)
);
CREATE INDEX IF NOT EXISTS stats_refresh_leases_expiry ON stats_refresh_leases(expires_at);
