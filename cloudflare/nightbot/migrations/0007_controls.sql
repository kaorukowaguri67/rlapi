CREATE TABLE nightbot_controls (
 id INTEGER PRIMARY KEY,
 generator INTEGER NOT NULL CHECK(generator IN (0,1)),
 personal INTEGER NOT NULL CHECK(personal IN (0,1)),
 public INTEGER NOT NULL CHECK(public IN (0,1)),
 emergency INTEGER NOT NULL CHECK(emergency IN (0,1)),
 changed_at INTEGER NOT NULL
);
INSERT INTO nightbot_controls VALUES(1,0,0,0,1,unixepoch());
ALTER TABLE commands ADD COLUMN owner_token INTEGER NOT NULL DEFAULT 0 CHECK(owner_token IN (0,1));
ALTER TABLE commands ADD COLUMN usage_minute INTEGER;
ALTER TABLE commands ADD COLUMN minute_hits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commands ADD COLUMN last_channel TEXT;
CREATE TRIGGER nightbot_record_channel AFTER UPDATE OF use_count ON commands
WHEN NEW.use_count = OLD.use_count+1 AND NEW.last_channel IS NOT NULL
BEGIN
 INSERT INTO usage_channels(token_hash,reported_channel,count,last_used_at)
 VALUES(NEW.token_hash,NEW.last_channel,1,NEW.last_used_at)
 ON CONFLICT(token_hash,reported_channel) DO UPDATE SET
 count=count+1,last_used_at=excluded.last_used_at;
END;
UPDATE commands
SET usage_minute=(SELECT window_start/60 FROM rate_limits WHERE key='use:'||token_hash),
    minute_hits=COALESCE((SELECT hits FROM rate_limits WHERE key='use:'||token_hash),0)
WHERE EXISTS(SELECT 1 FROM rate_limits WHERE key='use:'||token_hash);
CREATE TABLE nightbot_classification_audit (
 id INTEGER PRIMARY KEY,
 token_hash TEXT NOT NULL,
 owner_token INTEGER NOT NULL,
 changed_at INTEGER NOT NULL
);
CREATE TRIGGER nightbot_audit_classification AFTER UPDATE OF owner_token ON commands
WHEN NEW.owner_token != OLD.owner_token
BEGIN
 INSERT INTO nightbot_classification_audit(token_hash,owner_token,changed_at)
 VALUES(NEW.token_hash,NEW.owner_token,unixepoch());
END;
