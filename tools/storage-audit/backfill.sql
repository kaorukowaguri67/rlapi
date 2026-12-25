-- Run inside the same offline write transaction as compact.sql.
INSERT INTO audit_players(label) SELECT DISTINCT player_id FROM mmr_history ORDER BY player_id;
INSERT INTO audit_seasons(label) SELECT DISTINCT season FROM mmr_history WHERE season IS NOT NULL ORDER BY season;
INSERT INTO audit_history
 SELECT h.id,p.id,h.playlist_id,h.mmr,h.observed_at,h.raw_mmr,h.tier,
 h.division,h.matches_played,h.win_streak,h.placement_matches,s.id,
 h.mu,h.sigma,h.reward_level,h.reward_wins,h.last_confirmed_at
 FROM mmr_history h JOIN audit_players p ON p.label=h.player_id
 LEFT JOIN audit_seasons s ON s.label=h.season ORDER BY h.id;
