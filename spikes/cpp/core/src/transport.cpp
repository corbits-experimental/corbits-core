#include "corbits/transport.hpp"

#include <algorithm>
#include <array>
#include <charconv>

namespace corbits {
namespace {

constexpr std::array<std::string_view, 4> kSchemes = {"https", "wss", "http", "ws"};

bool digit(char c) {
  return c >= '0' && c <= '9';
}
bool lower_alnum(char c) {
  return (c >= 'a' && c <= 'z') || digit(c);
}
bool lower_hex(char c) {
  return digit(c) || (c >= 'a' && c <= 'f');
}

// The schemes whose hop is TLS, and so take `ca` and `pin`.
bool tls(std::string_view scheme) {
  return scheme == "https" || scheme == "wss";
}

// Calls `each` with every piece of `s` between `sep`, as JavaScript's
// split does, stopping at the first it rejects.
template <typename F>
bool all_split(std::string_view s, std::string_view sep, F each) {
  for (;;) {
    auto at = s.find(sep);
    if (!each(s.substr(0, at))) return false;
    if (at == std::string_view::npos) return true;
    s.remove_prefix(at + sep.size());
  }
}

std::size_t count_split(std::string_view s, std::string_view sep) {
  std::size_t n = 0;
  (void)all_split(s, sep, [&](std::string_view) { return ++n, true; });
  return n;
}

bool scheme_fits(std::string_view s) {
  return !s.empty() && s[0] >= 'a' && s[0] <= 'z' &&
         std::all_of(s.begin(), s.end(), [](char c) { return lower_alnum(c) || c == '+' || c == '.' || c == '-'; });
}

bool label(std::string_view s) {
  return !s.empty() && lower_alnum(s.front()) && lower_alnum(s.back()) &&
         std::all_of(s.begin(), s.end(), [](char c) { return lower_alnum(c) || c == '-'; });
}

// A decimal number of at most `width` digits with no leading zero, or
// nothing.
std::optional<std::uint32_t> number(std::string_view s, std::size_t width) {
  if (s.empty() || s.size() > width || (s.size() > 1 && s[0] == '0')) return std::nullopt;
  if (!std::all_of(s.begin(), s.end(), digit)) return std::nullopt;
  std::uint32_t n = 0;
  std::from_chars(s.data(), s.data() + s.size(), n);
  return n;
}

bool ipv4(std::string_view host) {
  return count_split(host, ".") == 4 && all_split(host, ".", [](std::string_view o) {
           auto n = number(o, 3);
           return n && *n <= 255;
         });
}

// `[` hex groups `]`: eight groups, or fewer with one `::`; no embedded
// IPv4 and no zone.
bool ipv6(std::string_view host) {
  if (host.size() < 2 || host.front() != '[' || host.back() != ']') return false;
  auto inner = host.substr(1, host.size() - 2);
  auto halves = count_split(inner, "::");
  if (halves > 2) return false;
  std::size_t groups = 0;
  bool fits = all_split(inner, "::", [&](std::string_view half) {
    if (half.empty()) return true;
    return all_split(half, ":", [&](std::string_view g) {
      ++groups;
      return !g.empty() && g.size() <= 4 && std::all_of(g.begin(), g.end(), lower_hex);
    });
  });
  return fits && (halves == 2 ? groups <= 7 : groups == 8);
}

bool hostname(std::string_view host) {
  if (host.starts_with('[')) return ipv6(host);
  if (!all_split(host, ".", label)) return false;
  // A last label that begins with a digit is an address, written in full.
  auto last = host.substr(host.rfind('.') == std::string_view::npos ? 0 : host.rfind('.') + 1);
  return digit(last[0]) ? ipv4(host) : true;
}

// Printable ASCII but space, `?`, `#` and `\`, after a leading `/`.
bool path_fits(std::string_view path) {
  return path.starts_with('/') && std::all_of(path.begin(), path.end(), [](char c) {
           return c >= 0x21 && c <= 0x7e && c != '?' && c != '#' && c != '\\';
         });
}

// `sha256/` and 43 base64 characters and `=`: a SHA-256 digest.
bool pin_fits(std::string_view pin) {
  constexpr std::string_view kPrefix = "sha256/";
  if (pin.size() != kPrefix.size() + 44 || !pin.starts_with(kPrefix) || !pin.ends_with('=')) return false;
  auto digest = pin.substr(kPrefix.size(), 43);
  return std::all_of(digest.begin(), digest.end(), [](char c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || digit(c) || c == '+' || c == '/';
  });
}

}  // namespace

std::optional<Endpoint> parse_endpoint(std::string_view endpoint) {
  auto at = endpoint.find("://");
  if (at == std::string_view::npos) return std::nullopt;
  auto scheme = endpoint.substr(0, at);
  auto rest = endpoint.substr(at + 3);
  auto slash = rest.find('/');
  auto authority = rest.substr(0, slash);
  auto path = slash == std::string_view::npos ? std::string_view{} : rest.substr(slash);
  auto colon = authority.rfind(':');
  auto bracket = authority.rfind(']');
  bool ported = colon != std::string_view::npos && (bracket == std::string_view::npos || colon > bracket);
  auto host = ported ? authority.substr(0, colon) : authority;
  std::optional<std::uint16_t> port;
  if (ported) {
    auto n = number(authority.substr(colon + 1), 5);
    if (!n || *n == 0 || *n > 65535) return std::nullopt;
    port = static_cast<std::uint16_t>(*n);
  }
  if (!scheme_fits(scheme) || !hostname(host) || (!path.empty() && !path_fits(path))) return std::nullopt;
  return Endpoint{std::string(scheme), std::string(host), port, std::string(path)};
}

bool loopback(std::string_view host) {
  return host == "localhost" || host == "[::1]" || (ipv4(host) && host.starts_with("127."));
}

Result<Endpoint, EndpointRefusal> open_endpoint(std::string_view endpoint, const EndpointOptions& options) {
  auto at = endpoint.find("://");
  auto authority = at == std::string_view::npos ? std::string_view{} : endpoint.substr(at + 3);
  authority = authority.substr(0, authority.find('/'));
  if (authority.find('@') != std::string_view::npos) {
    return Err{EndpointRefusal{
        "userinfo",
        "the endpoint carries a user name or password: give the credential as the token, never in the endpoint"}};
  }
  auto parsed = parse_endpoint(endpoint);
  if (!parsed) {
    return Err{EndpointRefusal{"not-an-endpoint",
                               "the endpoint is not scheme://host[:port][/path] in lower case: give one such as "
                               "https://hub.example or http://localhost:8080"}};
  }
  const auto& scheme = parsed->scheme;
  if (std::find(kSchemes.begin(), kSchemes.end(), scheme) == kSchemes.end()) {
    return Err{EndpointRefusal{"scheme", "the scheme " + scheme + " is not one of https, wss, http, ws"}};
  }
  std::string secure = scheme == "ws" ? "wss" : "https";
  if (!tls(scheme) && (options.ca || options.pin)) {
    return Err{EndpointRefusal{"tls-option",
                               "ca and pin check a TLS certificate, and " + scheme + " has none: use " + secure}};
  }
  if (options.pin && !pin_fits(*options.pin)) {
    return Err{EndpointRefusal{"tls-option",
                               "the pin is not sha256/<base64>: give the base64 SHA-256 of the server "
                               "certificate's SubjectPublicKeyInfo"}};
  }
  if (options.ca && options.ca->find("-----BEGIN CERTIFICATE-----") == std::string::npos) {
    return Err{EndpointRefusal{"tls-option", "ca is not a PEM certificate: give the CA's PEM text"}};
  }
  if (tls(scheme) || options.insecure || loopback(parsed->host)) return std::move(*parsed);
  return Err{EndpointRefusal{"not-loopback",
                             std::string(endpoint) + " is not loopback: use " + secure + ", or pass insecure: true"}};
}

std::optional<EndpointRefusal> endpoint_refusal(std::string_view endpoint, const EndpointOptions& options) {
  auto opened = open_endpoint(endpoint, options);
  if (opened) return std::nullopt;
  return std::move(opened).error();
}

}  // namespace corbits
