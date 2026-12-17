package rlapi

import (
 "context"
 "errors"
 "fmt"
 "net"

 "github.com/gorilla/websocket"
)

type psyHTTPStatusError struct { Code int }

func (e psyHTTPStatusError) Error() string { return fmt.Sprintf("unexpected HTTP status: %d", e.Code) }

// PsyNetFailureCode returns only allowlisted labels. Upstream error messages,
// response bodies, socket addresses, account identifiers and tokens are never
// copied into diagnostic logs.
func PsyNetFailureCode(err error) string {
 if err == nil { return "ok" }
 if errors.Is(err,ErrDuplicateLogin){return "duplicate_login"}
 var upstream *psyNetError
 var value psyNetError
 var upstreamType string
 if errors.As(err,&upstream) && upstream!=nil { upstreamType=upstream.Type
 } else if errors.As(err,&value) { upstreamType=value.Type }
 if upstreamType!="" {
  switch upstreamType {
  case "DuplicateLogin": return "duplicate_login"
  case "InvalidAuthTicket","InvalidAuthToken","AuthTicketExpired": return "auth_ticket_rejected"
  case "InvalidBuild","InvalidBuildID","InvalidBuildSecret","VersionMismatch","UpdateRequired": return "build_rejected"
  case "TooManyRequests","RateLimited": return "rate_limited"
  case "ServiceUnavailable","ServerUnavailable": return "upstream_unavailable"
  default: return "upstream_rejected"
  }
 }
 var status psyHTTPStatusError
 if errors.As(err,&status) && status.Code>=100 && status.Code<=599 { return fmt.Sprintf("http_%d",status.Code) }
 if errors.Is(err,websocket.ErrBadHandshake) { return "websocket_handshake" }
 if errors.Is(err,context.DeadlineExceeded) { return "timeout" }
 if errors.Is(err,context.Canceled) { return "canceled" }
 var dns *net.DNSError
 if errors.As(err,&dns) { if dns.Timeout(){return "timeout"};return "dns_failure" }
 var network net.Error
 if errors.As(err,&network) { if network.Timeout(){return "timeout"};return "network_error" }
 return "unclassified"
}
