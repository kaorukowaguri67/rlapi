CREATE TABLE IF NOT EXISTS service_auth (
 id INTEGER PRIMARY KEY CHECK(id=1),
 account_id TEXT,
 device_id TEXT,
 device_secret TEXT,
 epic_refresh_token TEXT,
 eos_refresh_token TEXT,
 refresh_token TEXT,
 updated_at INTEGER
);
