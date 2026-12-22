CREATE TABLE nightbot_credentials (
 id INTEGER PRIMARY KEY CHECK(id=1),
 ciphertext TEXT NOT NULL,
 updated_at INTEGER NOT NULL
);
