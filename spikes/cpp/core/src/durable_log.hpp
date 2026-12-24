// What a durable function's log says, shared by the engine that writes it and
// the reader that has no function: the ids, the step records and the facts of
// the module `durable`.
#pragma once

#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/durable.hpp"

namespace corbits::durable::log {

inline constexpr std::string_view kModule = "durable";
inline constexpr std::string_view kStopKind = "input.durable:stop";
inline constexpr std::string_view kStopStep = "durable-stop";

// --- ids: made and compared, never parsed ---

[[nodiscard]] std::string call_id(std::string_view step, std::int64_t attempt);
[[nodiscard]] std::string timeout_id(std::string_view step, std::int64_t attempt);
[[nodiscard]] std::string retry_id(std::string_view step, std::int64_t attempt);
[[nodiscard]] std::string sleep_id(std::string_view step);
[[nodiscard]] std::string quiet_id(std::string_view step);
[[nodiscard]] std::string undo_id(std::string_view step);
[[nodiscard]] std::string child_run_id(std::string_view run_id, std::string_view step, std::int64_t attempt);
// The gate of the k-th park of a run.
[[nodiscard]] std::string changed_gate(std::int64_t k);

// The attempt some id of the format was made for.
struct Attempt {
  std::string step;
  std::int64_t k = 0;
};
template <class Id>
std::optional<Attempt> attempt_of(const RunState& state, std::string_view id, Id make) {
  for (const auto& [step, view] : state.steps) {
    for (auto k = view.attempt; k >= 1; --k) {
      if (make(step, k) == id) return Attempt{step, k};
    }
  }
  return std::nullopt;
}

// --- what no log may hold ---

inline constexpr std::int64_t kDayMs = 86400000;
inline constexpr std::int64_t kMostAttempts = 1000;
// A hundred years of 365 days. A limit that hung on the clock would refuse at
// a replay what it took at first.
inline constexpr std::int64_t kLongestMs = 100 * 365 * kDayMs;
// How deep a value a step sends or shows may nest, itself counted.
inline constexpr int kDeepest = 32;

// Why what stands under a step's `key` is refused where it is asked for, and
// makes a record that holds it unreadable; or none.
[[nodiscard]] std::optional<std::string> ask_refusal(std::string_view key, json::Value ask);
// The same of an undo that is to be given an output as `output_as`.
[[nodiscard]] std::optional<std::string> output_refusal(json::Value ask, std::string_view output_as);

// --- records ---

// A step.started's input read back: the policy it was begun under, whatever
// the function says now.
struct Record {
  std::string key;
  Value ask;
  std::int64_t n = 0;  // 0 for an undo's or the stop's
  std::optional<Retry> retry;
  std::optional<std::int64_t> timeout_ms;
  bool idempotent = false;
  Value undo;
  std::optional<std::string> output_as;  // of an undo as its step's record holds it
};
// The record of the step `id`, or none for one that cannot be read, by any
// line of durable.read.unreadable. The engine and the reader both ask this,
// so that what one goes on from the other never calls unread.
[[nodiscard]] std::optional<Record> read_record(std::string_view id, const Value& record);
// The `undo` in a step's record, by the same words.
[[nodiscard]] std::optional<Record> read_undo(const Value& record);
// Whether a step is the undo of another, and whether it is the function's own:
// no step a function begins can have the id of an undo or of the stop.
[[nodiscard]] bool is_undo(std::string_view id);
[[nodiscard]] bool is_functions(std::string_view id);
// Whether the kind has an effect: only then may a failed attempt have had it.
[[nodiscard]] bool has_effect(std::string_view key);
// The value a view's `{ ref }` holds; null for a view that holds none.
[[nodiscard]] Value held(const Value& ref);
// Whether the step's output was erased, which leaves the ref empty.
[[nodiscard]] bool erased(const StepView& v);

// A step the function began.
struct FunctionStep {
  const StepView* view;
  Record record;
};
// The steps the function began, by `n`.
[[nodiscard]] std::vector<FunctionStep> function_steps(const RunState& state);

// --- the module's facts ---

struct Late {
  std::string step;
  Value output;  // empty for one too deep to record
};
struct Kept {
  std::string input_id, kind;
  Value data;  // null for one too deep to record
};
struct Parked {
  Problem problem;
  std::int64_t seen = 0;
  std::optional<std::string> hash;
};
// The module's events as an engine goes by them. One that lacks a field still
// happened: passed over, an end would run again a function whose steps were
// undone, and a park would open its gate a second time. It gives nothing else.
struct Facts {
  std::vector<Late> late;
  std::vector<std::string> doubted;  // steps
  std::vector<Kept> kept;            // in the order kept
  std::int64_t parks = 0;
  std::optional<Parked> parked;  // the last, whether or not the run still is
  Value ended;                   // the Failure the function ended with first, or empty
  bool unread = false;           // an event lacks a field a reader needs of it

  [[nodiscard]] bool doubts(std::string_view step) const;
};
[[nodiscard]] Facts facts(const RunState& state);

// --- what both make of it ---

[[nodiscard]] bool open(const StepView& v);
// Whether an attempt of this kind of step that failed with this code may have
// had its effect.
[[nodiscard]] bool in_doubt(std::string_view key, std::string_view code);
[[nodiscard]] std::string_view code_of(const Value& failure);
// Whether the run is parked: the gate of its last park is open.
[[nodiscard]] bool is_parked(const RunState& state, const Facts& facts);
// Whether the step has an undo and its effect may stand, so that it is due.
[[nodiscard]] bool owes_undo(const Record& r, const StepView& v, const Facts& facts);
// What an outcome or a child's end gave: an output, or a failure.
[[nodiscard]] Result<Value, Value> given(const Event& event);
// Whether a call of the step, any attempt's, has no outcome, or a child of it
// no end.
[[nodiscard]] bool unanswered(const RunState& state, const StepView& v);

}  // namespace corbits::durable::log
