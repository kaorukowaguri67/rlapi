-- Additive owner authentication; existing service_auth and history remain untouched.
CREATE TABLE IF NOT EXISTS owner_auth (
 id INTEGER PRIMARY KEY CHECK(id=1),
 password_salt TEXT NOT NULL,
 password_hash TEXT NOT NULL,
 recovery_hash TEXT,
 generation INTEGER NOT NULL DEFAULT 1,
 attempts INTEGER NOT NULL DEFAULT 0,
 retry_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS owner_sessions (
 token_hash TEXT PRIMARY KEY,
 generation INTEGER NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS owner_sessions_expiry ON owner_sessions(expires_at);
