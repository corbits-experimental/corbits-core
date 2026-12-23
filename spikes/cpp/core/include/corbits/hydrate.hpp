// What a port is sent for an intent and what of its answer the log records
// (§4.4): the input is made whole from the run's state and the envelopes
// held beside the log, and a sealed envelope never enters it.
#pragma once

#include <map>
#include <optional>
#include <string>
#include <string_view>

#include "corbits/json.hpp"
#include "corbits/kind.hpp"
#include "corbits/result.hpp"
#include "corbits/state.hpp"

namespace corbits {

// Sealed envelopes by their hash: secret material no log holds.
using Envelopes = std::map<std::string, std::string, std::less<>>;

// The input of an issued call, against any state folded through its intent.
Result<json::Shared, Failure> hydrate(const RunState& state, const PortOp& op, json::Shared issued,
                                      const Envelopes& envelopes);

// An op's output as the log records it. The envelope a seal answers is put
// in `envelopes`, and one delivered is taken out of them.
json::Shared redact(const PortOp& op, json::Shared output, Envelopes& envelopes);

// The context of a call for an intent of a run that has started, as JSON.
// `key`: a module op's idempotency key.
[[nodiscard]] std::string port_context(const RunState& state, std::string_view intent_id,
                                       std::optional<std::string_view> key = std::nullopt);

}  // namespace corbits
