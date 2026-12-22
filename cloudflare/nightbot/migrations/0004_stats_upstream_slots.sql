-- Independent global concurrency slots for Nightbot's low-priority stats traffic.
-- Owners are random and may release only their own slot; crashed Workers expire.
CREATE TABLE IF NOT EXISTS stats_upstream_slots (
 slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 0 AND 2),
 owner TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
