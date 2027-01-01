-- One database, non-secret settings; independent signing/encryption keys derive
-- from the externally protected bridge root with distinct domain labels.
CREATE TABLE IF NOT EXISTS runtime_settings (
 id INTEGER PRIMARY KEY CHECK(id=1),
 nightbot_enabled INTEGER NOT NULL CHECK(nightbot_enabled IN (0,1)),
 backend_origin TEXT NOT NULL,
 nightbot_creation INTEGER NOT NULL DEFAULT 0 CHECK(nightbot_creation IN (0,1)),
 nightbot_serving INTEGER NOT NULL DEFAULT 0 CHECK(nightbot_serving IN (0,1)),
 primary_account_id TEXT NOT NULL DEFAULT '',
 support_email TEXT NOT NULL DEFAULT '',
 updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS nightbot_credential_archive (
 fence INTEGER PRIMARY KEY, ciphertext TEXT NOT NULL, original_updated_at INTEGER NOT NULL,
 archived_at INTEGER NOT NULL DEFAULT (unixepoch())
);
