CREATE TABLE account_policy (
 platform TEXT NOT NULL, player_id TEXT NOT NULL,
 restricted INTEGER NOT NULL DEFAULT 0, vip INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(platform, player_id)
);
CREATE TABLE command_alias (
 token_hash TEXT PRIMARY KEY REFERENCES commands(token_hash),
 alias TEXT NOT NULL UNIQUE
);
-- Reject conflicting preexisting data instead of silently deleting commands.
CREATE UNIQUE INDEX one_live_command ON commands(player_platform,lower(player_id)) WHERE state!='revoked';
