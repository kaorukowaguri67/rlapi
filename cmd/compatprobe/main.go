// Command compatprobe verifies a candidate against PsyNet using an explicitly
// authorized test account. It never changes production settings or prints secrets.
package main

import (
 "errors"
 "fmt"
 "os"
 "regexp"
 "strings"

 rlapi "github.com/dank/rlapi"
)

var versionPattern = regexp.MustCompile(`^[0-9]{6}\.[0-9]{1,10}\.[0-9]{1,10}$`)
var featurePattern = regexp.MustCompile(`^[A-Za-z0-9_.]{1,128}$`)
var secretPattern = regexp.MustCompile(`^[A-Za-z0-9_+/=.-]{16,256}$`)

type candidate struct { version, feature, secret string }

func validate(c candidate) error {
 if !versionPattern.MatchString(c.version) || !featurePattern.MatchString(c.feature) || !secretPattern.MatchString(c.secret) {
  return errors.New("invalid candidate fields")
 }
 return nil
}

func run() error {
 if os.Getenv("ENABLE_ISOLATED_PSYNET_PROBE") != "true" || os.Getenv("CONFIRM_DEDICATED_TEST_ACCOUNT") != "true" {
  return errors.New("explicit isolated test-account authorization required")
 }
 c := candidate{os.Getenv("CANDIDATE_GAME_VERSION"), os.Getenv("CANDIDATE_FEATURE_SET"), os.Getenv("CANDIDATE_BUILD_SECRET")}
 if err := validate(c); err != nil { return err }
 ticket := os.Getenv("PROBE_EPIC_AUTH_TICKET")
 id := os.Getenv("PROBE_EPIC_ACCOUNT_ID")
 name := os.Getenv("PROBE_EPIC_ACCOUNT_NAME")
 if ticket == "" || id == "" || strings.TrimSpace(name) == "" {
  return errors.New("authorized probe account credentials are not configured")
 }
 if err:=checkConfiguredIdentity();err!=nil{return err}
 client := rlapi.NewPsyNet()
 client.SetVersion(c.version, c.feature)
 client.SetBuildSecret(c.secret)
 // Avoid printing upstream error details: they can include sensitive request metadata.
 rpc, err := client.AuthPlayer(ticket, id, name)
 if err != nil { return errors.New("candidate authentication failed") }
 defer rpc.Close()
 fmt.Printf("Candidate authenticated successfully with isolated account: %s\n", c.version)
 return nil
}

func dispatch(args []string) error {
 if len(args)==0{return run()}
 if len(args)!=1 || args[0]!="--check-identity" {return errors.New("invalid probe arguments")}
 if err:=checkConfiguredIdentity();err!=nil{return err}
 fmt.Println("Configured staging ID matches the approved fingerprint and differs from production. No login attempted.")
 return nil
}

func main() {
 if err := dispatch(os.Args[1:]); err != nil {
  fmt.Fprintln(os.Stderr, "Isolated PsyNet probe:", err.Error())
  os.Exit(1)
 }
}
