// An event: its envelope read into fields, its payload
// kept as the JSON it arrived as. An Event shares its document, so copying
// one, keeping it in a state's views or handing it to a director copies no
// payload.
#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#include "corbits/json.hpp"
#include "corbits/kind.hpp"
#include "corbits/result.hpp"

namespace corbits {

inline constexpr int kFormat = 1;
inline constexpr std::size_t kMaxEventBytes = 262144;

struct Actor {
  std::string_view executor_id;
  std::int64_t lease = 0;  // an integer of at least 1
};

// Why parseEvent refused an event: a format it does not read, a kind that
// is no kind, or a shape.
enum class Refusal : std::uint8_t { format, kind, shape };

struct ParseError {
  Refusal refusal;
  Issues issues;
};

class Event {
 public:
  [[nodiscard]] std::int64_t seq() const { return seq_; }
  [[nodiscard]] std::string_view run_id() const { return run_id_; }
  [[nodiscard]] std::string_view id() const { return id_; }
  [[nodiscard]] std::string_view at() const { return at_; }
  [[nodiscard]] std::optional<std::string_view> causation_id() const { return causation_id_; }
  [[nodiscard]] Actor actor() const { return actor_; }
  [[nodiscard]] std::string_view kind() const { return kind_; }
  [[nodiscard]] EventClass cls() const { return cls_; }
  [[nodiscard]] const KindOf& kind_of() const { return kind_of_; }
  // The kernel kind, or null for a module's.
  [[nodiscard]] const KernelKind* kernel() const;
  [[nodiscard]] bool is(Kernel k) const;
  [[nodiscard]] bool is_module() const { return std::holds_alternative<ModuleKind>(kind_of_); }

  [[nodiscard]] json::Value data() const { return data_.value(); }
  [[nodiscard]] json::Shared shared(json::Value v) const { return data_.at(v); }
  [[nodiscard]] json::Value root() const { return json_.value(); }
  [[nodiscard]] const json::Shared& json() const { return json_; }

  // The members most read: an intent's and an outcome's intentId, an
  // input's inputId.
  [[nodiscard]] std::optional<std::string_view> intent_id() const { return data().find_string("intentId"); }
  [[nodiscard]] std::optional<std::string_view> input_id() const { return data().find_string("inputId"); }

  // What the event costs held: its document's text and tape.
  [[nodiscard]] std::size_t footprint() const { return json_.document()->footprint(); }

 private:
  friend Result<Event, ParseError> parse_event(json::Shared value);
  json::Shared json_;
  json::Shared data_;
  std::int64_t seq_ = 0;
  std::string_view run_id_, id_, at_, kind_;
  std::optional<std::string_view> causation_id_;
  Actor actor_;
  EventClass cls_ = EventClass::decision;
  KindOf kind_of_ = UnknownKind{};
};

// parseEvent: checks a value is an Event of this format, closed, and reads
// its envelope.
Result<Event, ParseError> parse_event(json::Shared value);
Result<Event, ParseError> parse_event(std::string text);

// Writes an event as a store keeps it, its envelope in one order.
void write_event(json::Writer& w, const Event& e);
[[nodiscard]] std::string to_json(const Event& e);

// What the executor needs to make an event: the envelope it stamps and the
// payload, written out and parsed back, so every event it appends is one
// parse_event accepted.
struct Envelope {
  std::string_view run_id;
  std::int64_t seq;
  std::string_view id;
  std::string_view at;
  std::optional<std::string_view> causation_id;
  Actor actor;
  std::optional<std::string_view> blobs{};  // the event's `blobs`, as JSON
};
Result<Event, ParseError> make_event(const Envelope& env, std::string_view kind, json::Value data);
// The same, with a payload given as JSON text.
Result<Event, ParseError> make_event(const Envelope& env, std::string_view kind, std::string_view data_json);

}  // namespace corbits
