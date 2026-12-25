-- Offline shadow candidate. Chronological page rows share the same B-tree.
CREATE TABLE audit_players (id INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE);
CREATE TABLE audit_seasons (id INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE);
CREATE TABLE audit_history (
 id INTEGER NOT NULL,
 player INTEGER NOT NULL REFERENCES audit_players(id),
 playlist_id INTEGER NOT NULL,
 mmr INTEGER NOT NULL,
 observed_at INTEGER NOT NULL,
 raw_mmr REAL,
 tier INTEGER,
 division INTEGER,
 matches_played INTEGER,
 win_streak INTEGER,
 placement_matches INTEGER,
 season INTEGER REFERENCES audit_seasons(id),
 mu REAL,
 sigma REAL,
 reward_level INTEGER,
 reward_wins INTEGER,
 last_confirmed_at INTEGER,
 PRIMARY KEY(player,observed_at,id)
) WITHOUT ROWID;
-- Global high water and append-order scans still need the original unique ID.
CREATE UNIQUE INDEX audit_history_revision ON audit_history(id);
CREATE INDEX audit_history_lookup ON audit_history(player,playlist_id,observed_at DESC,id DESC);
CREATE VIEW audit_history_legacy AS
 SELECT h.id,p.label AS player_id,h.playlist_id,h.mmr,h.observed_at,h.raw_mmr,h.tier,
 h.division,h.matches_played,h.win_streak,h.placement_matches,s.label AS season,
 h.mu,h.sigma,h.reward_level,h.reward_wins,h.last_confirmed_at
 FROM audit_history h JOIN audit_players p ON p.id=h.player
 LEFT JOIN audit_seasons s ON s.id=h.season;
