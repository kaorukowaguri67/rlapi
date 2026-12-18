package main

import "testing"

func TestValidateCandidate(t *testing.T) {
 good := candidate{"261215.33795.537503", "PrimeUpdate61_FD47A7FCEE3748DC1C12691FB9E6E99A", "0123456789abcdef0123456789abcdef"}
 if err := validate(good); err != nil { t.Fatal(err) }
 cases := []candidate{
  {"", good.feature, good.secret},
  {"261215.33795.537503", "", good.secret},
  {"261215.33795.537503", good.feature, ""},
  {"261215.33795.537503", good.feature, "unsafe\nsecret"},
  {"261215.33795.537503", "bad feature", good.secret},
 }
 for _, c := range cases {
  if validate(c) == nil { t.Errorf("accepted invalid candidate") }
 }
}

func TestNoCredentialsFailsClosed(t *testing.T) {
 t.Setenv("CANDIDATE_GAME_VERSION", "261215.33795.537503")
 t.Setenv("CANDIDATE_FEATURE_SET", "PrimeUpdate61")
 t.Setenv("CANDIDATE_BUILD_SECRET", "0123456789abcdef0123456789abcdef")
 t.Setenv("PROBE_EPIC_AUTH_TICKET", "")
 t.Setenv("PROBE_EPIC_ACCOUNT_ID", "")
 t.Setenv("PROBE_EPIC_ACCOUNT_NAME", "")
 if run() == nil { t.Fatal("probe must refuse missing authorized credentials") }
}

func TestDirectProbeRequiresExplicitAuthorization(t *testing.T) {
 t.Setenv("CANDIDATE_GAME_VERSION", "261215.33795.537503")
 t.Setenv("CANDIDATE_FEATURE_SET", "PrimeUpdate61")
 t.Setenv("CANDIDATE_BUILD_SECRET", "0123456789abcdef0123456789abcdef")
 t.Setenv("PROBE_EPIC_AUTH_TICKET", "synthetic")
 t.Setenv("PROBE_EPIC_ACCOUNT_ID", "synthetic")
 t.Setenv("PROBE_EPIC_ACCOUNT_NAME", "synthetic")
 t.Setenv("ENABLE_ISOLATED_PSYNET_PROBE", "")
 t.Setenv("CONFIRM_DEDICATED_TEST_ACCOUNT", "")
 if run() == nil { t.Fatal("direct probe bypassed explicit authorization") }
 t.Setenv("ENABLE_ISOLATED_PSYNET_PROBE", "true")
 if run() == nil { t.Fatal("direct probe bypassed dedicated account confirmation") }
}
