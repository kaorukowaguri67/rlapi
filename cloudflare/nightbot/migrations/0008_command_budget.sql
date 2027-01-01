ALTER TABLE commands ADD COLUMN daily_limit INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER nightbot_daily_budget_check
BEFORE UPDATE OF use_count ON commands
WHEN NEW.use_count = OLD.use_count + 1
BEGIN
 SELECT CASE WHEN NEW.daily_limit < 1 OR NEW.daily_limit > 10000 OR EXISTS (
  SELECT 1 FROM rate_limits WHERE key='nightbot:commands:day'
  AND (window_start > (NEW.last_used_at / 86400) * 86400 OR
   (window_start = (NEW.last_used_at / 86400) * 86400 AND hits >= NEW.daily_limit))
 ) THEN RAISE(ABORT, 'Nightbot daily capacity reached') END;
END;

CREATE TRIGGER nightbot_daily_budget_record
AFTER UPDATE OF use_count ON commands
WHEN NEW.use_count = OLD.use_count + 1
BEGIN
 INSERT INTO rate_limits(key,window_start,hits)
 VALUES('nightbot:commands:day',(NEW.last_used_at / 86400) * 86400,1)
 ON CONFLICT(key) DO UPDATE SET
 hits=CASE WHEN window_start=excluded.window_start THEN hits+1 ELSE 1 END,
 window_start=excluded.window_start;
END;
