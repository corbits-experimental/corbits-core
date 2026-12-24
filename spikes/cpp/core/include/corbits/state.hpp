// RunState: the one fold every reader of a run uses, and
// what a director decides from. Ids and scalars are copied out of their
// events; payloads (a trigger, a turn, a gate's request, an output ref) stay
// in the event's document, shared, so folding a log copies no payload.
#pragma once

#include <array>
#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <unordered_set>
#include <vector>

#include "corbits/event.hpp"
#include "corbits/json.hpp"

namespace corbits {

enum class RunStatus : std::uint8_t { pending, running, completed, failed, cancelled };
enum class StepPhase : std::uint8_t { pending, running, completed, failed, routed, scheduled, cancelled, skipped };
enum class SidecarStatus : std::uint8_t { live, stopped, lost };

struct CancelRequest {
  std::string reason;
  std::string origin;
  std::optional<std::string> principal;
};

struct StatusView {
  RunStatus status = RunStatus::pending;
  int open_gates = 0;
  std::optional<std::string> run_id, started_id, director_ref, director_hash, start_hash, principal, pool;
  std::optional<std::string> previous_hash;  // the hash held before director_hash, where it was another
  std::int64_t replaced_seq = 0;             // of the director.resolved that set it; no part of the JSON
  std::optional<std::int64_t> schedule_to_start_ms;
  std::optional<std::string> started_at, ended_at;
  json::Shared modules, trigger, labels, output, error;
  std::optional<CancelRequest> cancel_requested;
  std::optional<std::string> erased;  // when every value of the run was erased (§3.7)
};

struct StepView {
  std::string step_id;
  StepPhase phase = StepPhase::pending;
  std::int64_t attempt = 0;
  std::optional<std::string> timer_id, input_id, routed_to, by;
  json::Shared input, output, error;
  std::int64_t settled_seq = 0;  // the seq of the event that settled it, 0 until one has
  std::int64_t first_seq = 0;    // of its first event, which orders steps by when they began; no part of the JSON
};

struct ConversationEntry {
  std::int64_t seq;
  json::Shared turn;
};

struct GateView {
  std::string gate_id;
  json::Shared data;  // the gate.opened payload
  std::string opened_at;

  // The hash that parked a run and the one it last went on under, as the
  // `parked` of the gate names them; none for a gate no run is parked at.
  struct Park {
    std::string_view under, went_on;
  };
  [[nodiscard]] std::optional<Park> park() const;
};

struct Await {
  json::Shared data;  // the signal.awaited payload
  std::optional<std::string> step_id;
  std::string signal_name;
  std::optional<std::string> correlation_id;
};

struct Signal {
  json::Shared data;  // the input.signal payload; written without inputId and sigs
  std::string signal_name;
  std::optional<std::string> correlation_id;
};

struct SignalsView {
  std::vector<Await> awaited;
  std::vector<Signal> unmatched;
  std::unordered_set<std::string> observed;
};

struct TimerView {
  std::string timer_id;
  std::string at;
  bool fired = false;
};

struct ChildView {
  std::string child_run_id;
  json::Shared spawned;  // the child.spawned payload: directorRef, directorHash, stepId, input
  bool cancel_requested = false;
  // The { kind, data } the first request asked for in the cancel's place,
  // until a plain cancel outdoes it.
  json::Shared cancel_input;
  std::int64_t spawned_seq = 0;
  json::Shared end;  // the end input.childEnded carried, once it came
};

// A message the run sent, to its parent or to a child.
struct SentMessage {
  std::string message_id;
  json::Shared data;  // the message.sent payload
};

struct SidecarView {
  std::string sidecar_id;
  std::string public_key;
  std::map<std::string, std::string> delivered;
  SidecarStatus status = SidecarStatus::live;
};

struct TokenUsage {
  static constexpr std::array<std::string_view, 5> kKeys = {"input", "output", "cacheRead", "cacheWrite", "thinking"};
  std::array<double, 5> counts{};
};

struct SourceUsage {
  std::string source_id;
  std::optional<std::string> model;
  TokenUsage usage;
};

struct UsageView {
  std::vector<SourceUsage> by_source;
  std::optional<SourceUsage> last;
  std::int64_t inferences = 0;
  std::int64_t attempts = 0;
  std::int64_t assistant_turns = 0;
  // The assistant turns since something from outside last reached the run
  // at rest, and whether it rests: its last turn an assistant's that calls
  // no tool.
  std::int64_t cycle_turns = 0;
  bool resting = false;
};

// What a module folded of the run: its state, and why it holds none of the
// run's events when it does not.
struct ModuleState {
  json::Shared state;
  std::optional<std::int64_t> unread;  // the version the run declared that it does not read
  bool absent = false;                 // a value of one of its events was not there to read
};

struct RunState {
  std::int64_t head = 0;
  std::unordered_set<std::string> input_ids;
  std::unordered_set<std::string> intent_ids;
  StatusView status;
  std::map<std::string, StepView, std::less<>> steps;
  std::vector<ConversationEntry> conversation;
  std::vector<Event> in_flight;
  std::vector<GateView> gates;
  SignalsView signals;
  std::vector<TimerView> timers;
  std::map<std::string, ChildView, std::less<>> children;
  std::vector<SentMessage> messages;
  std::vector<SidecarView> isolation;
  json::Shared tools;  // empty before an ok tools.list
  UsageView usage;
  // What the modules a reader holds folded, by name: beside the kernel's
  // views, and no part of them as JSON (§3.8).
  std::map<std::string, ModuleState, std::less<>> modules;

  [[nodiscard]] bool ended() const {
    return status.status == RunStatus::completed || status.status == RunStatus::failed ||
           status.status == RunStatus::cancelled;
  }
  // The run that spawned this one, as its trigger names it.
  [[nodiscard]] std::optional<std::string_view> parent_run_id() const;
  [[nodiscard]] const Event* in_flight_intent(std::string_view intent_id) const;
  [[nodiscard]] const TimerView* timer(std::string_view timer_id) const;
  [[nodiscard]] const GateView* gate(std::string_view gate_id) const;
  // The open gates that parked the run as the cause of a decision came, whoever
  // opened them. The state that decision is given already holds the hash it is
  // made under: a gate is held against the one before that.
  [[nodiscard]] std::vector<const GateView*> parked_gates() const;
  // The hash the log held before, where the last event replaced it: whoever
  // decides now is the first to under director_hash.
  [[nodiscard]] std::optional<std::string_view> replaced_hash() const;
  // The hash a parked run last went on under, which it goes back to wherever
  // that version is held. A gate opened under another hash than the one the
  // run is under is left from before, and says nothing of it.
  [[nodiscard]] std::optional<std::string_view> went_on_under() const;
  [[nodiscard]] const SidecarView* sidecar(std::string_view sidecar_id) const;
};

// reduce: the state after one more event. Lenient: any log folds.
void reduce(RunState& state, const Event& event);

// The state as JSON, as `states/<log>.jsonl` holds it.
void write_state(json::Writer& w, const RunState& state);
[[nodiscard]] std::string to_json(const RunState& state);

[[nodiscard]] std::string_view to_string(RunStatus s);
[[nodiscard]] std::string_view to_string(StepPhase p);
// Whether a step in `p` has come to its end: only a failed one goes on, by
// a retry.
[[nodiscard]] bool settled(StepPhase p);

}  // namespace corbits
