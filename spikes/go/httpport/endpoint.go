package httpport

import (
	"regexp"
	"strconv"
	"strings"
)

// The rule is a grammar over the endpoint's ASCII text, judged as written
//: nothing is normalised, so the
// string judged is the string dialed, and every spelling it admits as
// loopback is read alike by every parser.

// Schemes are the schemes the rule admits; https and wss are TLS, and so
// take a CA and a pin.
var Schemes = []string{"https", "wss", "http", "ws"}

var (
	schemeRE = regexp.MustCompile(`^[a-z][a-z0-9+.-]*$`)
	labelRE  = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`)
	octetRE  = regexp.MustCompile(`^(?:0|[1-9][0-9]{0,2})$`)
	portRE   = regexp.MustCompile(`^[1-9][0-9]{0,4}$`)
	// Printable ASCII but space, `?`, `#` and `\`.
	pathRE  = regexp.MustCompile(`^/[!-"$-/0->@-\[\]-~]*$`)
	hexRE   = regexp.MustCompile(`^[0-9a-f]{1,4}$`)
	pinRE   = regexp.MustCompile(`^sha256/[A-Za-z0-9+/]{43}=$`)
	digitRE = regexp.MustCompile(`^[0-9]`)
)

// EndpointRefused says why a client may not send its credential: Reason is
// the protocol's code, the first that applies (userinfo, not-an-endpoint,
// scheme, tls-option, not-loopback); Message is this spike's own sentence.
type EndpointRefused struct {
	Reason  string
	Message string
}

// EndpointOptions are what a client is given beside its endpoint. Only
// Insecure lifts a refusal, and only not-loopback. An empty CA or Pin is
// one not given.
type EndpointOptions struct {
	Insecure bool
	CA       string
	Pin      string
}

// Endpoint is an endpoint the grammar admits, in its parts. Path runs from
// the `/` on, or is empty; Port is 0 when none is written.
type Endpoint struct {
	Scheme string
	Host   string
	Port   int
	Path   string
}

func tls(scheme string) bool { return scheme == "https" || scheme == "wss" }

func ipv4(host string) bool {
	octets := strings.Split(host, ".")
	if len(octets) != 4 {
		return false
	}
	for _, o := range octets {
		if n, err := strconv.Atoi(o); !octetRE.MatchString(o) || err != nil || n > 255 {
			return false
		}
	}
	return true
}

// ipv6 takes `[` hex groups `]`: eight groups, or fewer with one `::`; no
// embedded IPv4 and no zone.
func ipv6(host string) bool {
	if !strings.HasPrefix(host, "[") || !strings.HasSuffix(host, "]") || len(host) < 2 {
		return false
	}
	halves := strings.Split(host[1:len(host)-1], "::")
	if len(halves) > 2 {
		return false
	}
	count := 0
	for _, half := range halves {
		if half == "" {
			continue
		}
		for _, group := range strings.Split(half, ":") {
			if !hexRE.MatchString(group) {
				return false
			}
			count++
		}
	}
	if len(halves) == 2 {
		return count <= 7
	}
	return count == 8
}

func hostname(host string) bool {
	if strings.HasPrefix(host, "[") {
		return ipv6(host)
	}
	labels := strings.Split(host, ".")
	for _, label := range labels {
		if !labelRE.MatchString(label) {
			return false
		}
	}
	// A last label that begins with a digit is an address, written in full.
	if digitRE.MatchString(labels[len(labels)-1]) {
		return ipv4(host)
	}
	return true
}

// ParseEndpoint gives the endpoint's parts, or false when the grammar
// refuses it: `scheme "://" host [":" port] ["/" path]`.
func ParseEndpoint(endpoint string) (Endpoint, bool) {
	scheme, rest, found := strings.Cut(endpoint, "://")
	if !found {
		return Endpoint{}, false
	}
	authority, path := rest, ""
	if slash := strings.IndexByte(rest, '/'); slash != -1 {
		authority, path = rest[:slash], rest[slash:]
	}
	host, port := authority, 0
	if colon := strings.LastIndexByte(authority, ':'); colon != -1 && colon > strings.LastIndexByte(authority, ']') {
		text := authority[colon+1:]
		n, err := strconv.Atoi(text)
		if !portRE.MatchString(text) || err != nil || n > 65535 {
			return Endpoint{}, false
		}
		host, port = authority[:colon], n
	}
	if !schemeRE.MatchString(scheme) || !hostname(host) || (path != "" && !pathRE.MatchString(path)) {
		return Endpoint{}, false
	}
	return Endpoint{Scheme: scheme, Host: host, Port: port, Path: path}, true
}

// Loopback decides the loopback interface on the string: `localhost`
// exactly, an address whose first octet is 127, or `[::1]` exactly.
func Loopback(host string) bool {
	return host == "localhost" || host == "[::1]" || (ipv4(host) && strings.HasPrefix(host, "127."))
}

// EndpointRefusal says why a client may not send its credential to
// endpoint, or nil when it may. No message repeats an endpoint that may
// carry a user name or password.
func EndpointRefusal(endpoint string, o EndpointOptions) *EndpointRefused {
	authority := ""
	if _, rest, found := strings.Cut(endpoint, "://"); found {
		authority, _, _ = strings.Cut(rest, "/")
	}
	if strings.Contains(authority, "@") {
		return &EndpointRefused{"userinfo", "the endpoint carries a user name or password: give the credential as the token, never in the endpoint"}
	}
	e, ok := ParseEndpoint(endpoint)
	if !ok {
		return &EndpointRefused{"not-an-endpoint", "the endpoint is not scheme://host[:port][/path] in lower case: give one such as https://hub.example or http://localhost:8080"}
	}
	known := false
	for _, s := range Schemes {
		known = known || s == e.Scheme
	}
	if !known {
		return &EndpointRefused{"scheme", "the scheme " + e.Scheme + " is not one of " + strings.Join(Schemes, ", ")}
	}
	secure := "https"
	if e.Scheme == "ws" {
		secure = "wss"
	}
	switch {
	case !tls(e.Scheme) && (o.CA != "" || o.Pin != ""):
		return &EndpointRefused{"tls-option", "ca and pin check a TLS certificate, and " + e.Scheme + " has none: use " + secure}
	case o.Pin != "" && !pinRE.MatchString(o.Pin):
		return &EndpointRefused{"tls-option", "the pin is not sha256/<base64>: give the base64 SHA-256 of the server certificate's SubjectPublicKeyInfo"}
	case o.CA != "" && !strings.Contains(o.CA, "-----BEGIN CERTIFICATE-----"):
		return &EndpointRefused{"tls-option", "ca is not a PEM certificate: give the CA's PEM text"}
	}
	if tls(e.Scheme) || o.Insecure || Loopback(e.Host) {
		return nil
	}
	return &EndpointRefused{"not-loopback", endpoint + " is not loopback: use " + secure + ", or pass insecure: true"}
}
