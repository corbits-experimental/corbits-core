package wire

import "regexp"

var bearer = regexp.MustCompile(`^[A-Za-z0-9._~+/-]+=*$`)

// IsBearerToken says whether a token is one an Authorization header may
// carry.
func IsBearerToken(token string) bool { return bearer.MatchString(token) }
