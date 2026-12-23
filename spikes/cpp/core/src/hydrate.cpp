#include "corbits/hydrate.hpp"

#include <vector>

namespace corbits {
namespace {

json::Shared document(std::string text) {
  return *json::parse_shared(std::move(text));
}

// inference.complete's port input: the conversation as of the intent, its
// first `conversation` entries, then the issued turns, consecutive user
// turns sent as one with their tool results first.
json::Shared with_conversation(const RunState& state, json::Value issued) {
  std::vector<json::Value> turns;
  if (auto n = issued.find("conversation")) {
    auto count = static_cast<std::size_t>(json::safe_integer(*n).value_or(0));
    for (std::size_t i = 0; i < count && i < state.conversation.size(); ++i) {
      turns.push_back(state.conversation[i].turn.value());
    }
  }
  if (auto more = issued.find("turns")) {
    for (auto t : more->items()) turns.push_back(t);
  }
  auto is_user = [&](std::size_t i) { return turns[i].find_string("role") == "user"; };

  std::string out;
  json::Writer w(out);
  w.begin_object();
  for (auto m : issued.members()) {
    if (m.key != "conversation" && m.key != "turns") w.key(m.key).value(m.value);
  }
  w.key("turns").begin_array();
  for (std::size_t i = 0, end = 0; i < turns.size(); i = end) {
    end = i + 1;
    while (is_user(i) && end < turns.size() && is_user(end)) ++end;
    if (end == i + 1) {
      w.value(turns[i]);
      continue;
    }
    w.begin_object();
    for (auto m : turns[i].members()) {
      if (m.key != "content") w.key(m.key).value(m.value);
    }
    w.key("content").begin_array();
    for (bool results : {true, false}) {
      for (std::size_t j = i; j < end; ++j) {
        for (auto block : turns[j].find("content")->items()) {
          if ((block.find_string("type") == "tool_result") == results) w.value(block);
        }
      }
    }
    w.end_array().end_object();
  }
  w.end_array().end_object();
  return document(std::move(out));
}

bool is(const PortOp& op, Port port, std::string_view name) {
  return op.port == port && op.name == name;
}

}  // namespace

Result<json::Shared, Failure> hydrate(const RunState& state, const PortOp& op, json::Shared issued,
                                      const Envelopes& envelopes) {
  auto v = issued.value();
  if (is(op, Port::inference, "complete")) return with_conversation(state, v);
  if (!is(op, Port::isolation, "deliver")) return issued;
  auto hash = v.find_string("envelopeHash").value_or("");
  auto held = envelopes.find(hash);
  if (held == envelopes.end()) {
    auto lost = failure("envelope-lost", "envelope " + std::string(hash) +
                                             " is not held here: the process that sealed it is gone; seal again");
    lost.retryable = true;
    return Err{lost};
  }
  std::string out;
  json::Writer w(out);
  w.begin_object().key("sidecarId").value(*v.find("sidecarId")).key("envelope").string(held->second);
  w.key("name").value(*v.find("name")).end_object();
  return document(std::move(out));
}

json::Shared redact(const PortOp& op, json::Shared output, Envelopes& envelopes) {
  auto v = output.value();
  auto hash = v.find_string("envelopeHash");
  if (is(op, Port::isolation, "deliver") && hash) {
    if (auto held = envelopes.find(*hash); held != envelopes.end()) envelopes.erase(held);
  }
  if (!is(op, Port::secrets, "seal") || !v.is_object()) return output;
  auto envelope = v.find_string("envelope");
  if (hash && envelope) envelopes.insert_or_assign(std::string(*hash), std::string(*envelope));
  std::string out;
  json::Writer w(out);
  w.begin_object();
  for (auto m : v.members()) {
    if (m.key != "envelope") w.key(m.key).value(m.value);
  }
  w.end_object();
  return document(std::move(out));
}

std::string port_context(const RunState& state, std::string_view intent_id, std::optional<std::string_view> key) {
  const auto& s = state.status;
  std::string out;
  json::Writer w(out);
  w.begin_object().key("runId").string(s.run_id.value_or("")).key("intentId").string(intent_id);
  w.key("directorRef").string(s.director_ref.value_or(""));
  if (s.principal) w.key("principal").string(*s.principal);
  if (!s.labels.empty()) w.key("labels").value(s.labels.value());
  if (auto parent = state.parent_run_id()) w.key("parentRunId").string(*parent);
  if (key) w.key("key").string(*key);
  w.end_object();
  return out;
}

}  // namespace corbits
