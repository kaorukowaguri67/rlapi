package main

import (
	"github.com/dank/rlapi"
	"math"
)

// Missing competitive modes must not replace a known-good cache entry.
func completeCompetitiveSkills(skills []rlapi.Skill) bool {
	var seen [14]bool
	for _, s := range skills {
		switch s.Playlist {
		case 10, 11, 13:
		default:
			continue
		}
		mmr := math.Round(s.MMR*20 + 100)
		if seen[s.Playlist] || math.IsNaN(mmr) || mmr < 0 || mmr > 10000 || s.Tier < 0 || s.Tier > 22 || s.Division < 0 || s.Division > 3 || s.MatchesPlayed < 0 || s.PlacementMatchesPlayed < 0 {
			return false
		}
		seen[s.Playlist] = true
	}
	return seen[10] && seen[11] && seen[13]
}
