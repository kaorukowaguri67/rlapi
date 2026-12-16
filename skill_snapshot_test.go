package rlapi

import (
	"strings"
	"testing"
)

func TestCompetitiveZeroAndMissing(t *testing.T) {
	const valid = `{"Skills":[{"Playlist":11,"MMR":0,"Tier":0,"Division":0,"MatchesPlayed":0,"Mu":0,"Sigma":0,"WinStreak":0,"PlacementMatchesPlayed":0}],"RewardLevels":{"SeasonLevel":0,"SeasonLevelWins":0}}`
	if _, err := decodeCompetitiveSnapshot([]byte(valid)); err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"MMR", "Mu", "Sigma", "Tier", "Division", "MatchesPlayed", "PlacementMatchesPlayed", "WinStreak", "SeasonLevel", "SeasonLevelWins"} {
		for _, replacement := range []string{`"Other":0`, `"` + field + `":null`} {
			if _, err := decodeCompetitiveSnapshot([]byte(strings.Replace(valid, `"`+field+`":0`, replacement, 1))); err == nil {
				t.Fatal(field)
			}
		}
	}
}
