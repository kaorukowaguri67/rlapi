package rlapi

import (
	"context"
	"encoding/json"
	"errors"
)

// GetCompetitiveSnapshot validates presence before decoding numbers. Keep the
// general-purpose GetPlayerSkill API permissive for non-dashboard clients.
func (p *PsyNetRPC) GetCompetitiveSnapshot(ctx context.Context, playerID PlayerID) (*GetPlayerSkillResponse, error) {
	var raw json.RawMessage
	if err := p.sendRequestSync(ctx, "Skills/GetPlayerSkill v1", GetPlayerSkillRequest{PlayerID: playerID}, &raw); err != nil {
		return nil, err
	}
	return decodeCompetitiveSnapshot(raw)
}

func decodeCompetitiveSnapshot(raw []byte) (*GetPlayerSkillResponse, error) {
	var wire struct {
		Skills       []map[string]*json.RawMessage
		RewardLevels map[string]*json.RawMessage
	}
	var result GetPlayerSkillResponse
	if json.Unmarshal(raw, &wire) != nil || json.Unmarshal(raw, &result) != nil || wire.RewardLevels["SeasonLevel"] == nil || wire.RewardLevels["SeasonLevelWins"] == nil || result.RewardLevels.SeasonLevel < 0 || result.RewardLevels.SeasonLevelWins < 0 {
		return nil, errors.New("invalid skill snapshot or reward counters")
	}
	for i, s := range result.Skills {
		if s.Playlist != 10 && s.Playlist != 11 && s.Playlist != 13 {
			continue
		}
		for _, field := range []string{"MMR", "Mu", "Sigma", "Tier", "Division", "MatchesPlayed", "PlacementMatchesPlayed", "WinStreak"} {
			if wire.Skills[i][field] == nil {
				return nil, errors.New("missing competitive field: " + field)
			}
		}
	}
	return &result, nil
}
