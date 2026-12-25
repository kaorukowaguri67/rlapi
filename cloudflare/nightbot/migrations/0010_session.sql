-- One global slot, including while the incoming Epic identity is unknown.
INSERT OR IGNORE INTO nightbot_credentials VALUES(1,'',unixepoch());
ALTER TABLE nightbot_credentials ADD COLUMN owner TEXT NOT NULL DEFAULT '';
ALTER TABLE nightbot_credentials ADD COLUMN fence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nightbot_credentials ADD COLUMN expires INTEGER NOT NULL DEFAULT 0;
ALTER TABLE nightbot_credentials ADD COLUMN armed INTEGER NOT NULL DEFAULT 0;
