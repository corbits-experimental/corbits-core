// Where a client may send its credential. A grammar over the endpoint's ASCII text, judged as written:
// nothing is normalised, so the string judged is the string dialed. Pure,
// so a device's client holds the same rule as the desktop worker. Pinned
// by conformance/transport/endpoints.jsonl.
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

#include "corbits/result.hpp"

namespace corbits {

// An endpoint the grammar admits, in its parts:
// `scheme "://" host [":" port] ["/" path]`.
struct Endpoint {
  std::string scheme;
  std::string host;  // as written; an IPv6 address in its brackets
  std::optional<std::uint16_t> port;
  std::string path;  // from the `/` on, or empty
};

// What a client is given beside the endpoint. Only `insecure` lifts a
// refusal, and only not-loopback.
struct EndpointOptions {
  bool insecure = false;
  std::optional<std::string> ca;
  std::optional<std::string> pin;
};

// Why a credential may not be sent: `reason` is the protocol's code, the
// first that applies (userinfo, not-an-endpoint, scheme, tls-option,
// not-loopback); `message` this spike's own sentence, which never repeats
// an endpoint that may carry a user name or password.
struct EndpointRefusal {
  std::string reason;
  std::string message;
};

// The endpoint's parts, or nothing when the grammar refuses it.
[[nodiscard]] std::optional<Endpoint> parse_endpoint(std::string_view endpoint);

// `localhost` exactly, an IPv4 address whose first octet is 127, or `[::1]`
// exactly.
[[nodiscard]] bool loopback(std::string_view host);

// Why a credential may not be sent to `endpoint`, or nothing.
[[nodiscard]] std::optional<EndpointRefusal> endpoint_refusal(std::string_view endpoint,
                                                              const EndpointOptions& options = {});

// The endpoint in its parts, or the refusal.
[[nodiscard]] Result<Endpoint, EndpointRefusal> open_endpoint(std::string_view endpoint,
                                                              const EndpointOptions& options = {});

}  // namespace corbits
