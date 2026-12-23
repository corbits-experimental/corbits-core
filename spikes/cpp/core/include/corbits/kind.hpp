// The event kinds and the driven ops, each
// a constexpr table with a row per item, as the documents' tables have.
#pragma once

#include <cstdint>
#include <span>
#include <string_view>
#include <variant>

#include "corbits/shape.hpp"

namespace corbits {

enum class EventClass : std::uint8_t { decision, intent, outcome, input };

// The six ports a director's intents reach.
enum class Port : std::uint8_t { inference, tools, messaging, access, secrets, isolation };
inline constexpr std::size_t kPortCount = 6;

// One driven op, a row of PORT_OPS.
struct PortOp {
  Port port;
  std::string_view port_name;
  std::string_view name;
  bool idempotent;
  std::string_view intent_kind;
  std::string_view outcome_kind;
  const shape::Shape* issued;    // what the intent records
  const shape::Shape* output;    // what the port answers
  const shape::Shape* recorded;  // what the outcome records
};

// Every kernel kind, in the order of the transition rules' table.
enum class Kernel : std::uint8_t {
  run_started,
  director_resolved,
  run_completed,
  run_failed,
  run_cancelled,
  cancel_propagated,
  step_started,
  step_completed,
  step_failed,
  step_skipped,
  step_attempt_scheduled,
  signal_awaited,
  signal_abandoned,
  gate_opened,
  gate_cleared,
  child_spawned,
  child_cancel_requested,
  message_sent,
  turn_appended,
  turn_compacted,
  usage_recorded,
  checkpoint,
  timer_set,
  timer_cleared,
  values_erased,
  input_message,
  input_signal,
  input_cancel,
  input_timer,
  input_answer,
  input_child_ended,
  input_refused,
  intent_inference_complete,
  outcome_inference_complete,
  intent_tools_run,
  outcome_tools_run,
  intent_tools_list,
  outcome_tools_list,
  intent_messaging_send,
  outcome_messaging_send,
  intent_access_decide,
  outcome_access_decide,
  intent_secrets_resolve,
  outcome_secrets_resolve,
  intent_secrets_seal,
  outcome_secrets_seal,
  intent_isolation_start,
  outcome_isolation_start,
  intent_isolation_deliver,
  outcome_isolation_deliver,
  intent_isolation_call,
  outcome_isolation_call,
  intent_isolation_stop,
  outcome_isolation_stop,
};

struct KernelKind {
  Kernel id;
  std::string_view name;
  EventClass cls;
  const shape::Shape* data;  // decisions and inputs; null for intents and outcomes,
  const PortOp* op;          // whose payload their op's shapes give
};

// A module's kind, `<module>:<name>` behind its class's prefix (§3.8).
struct ModuleKind {
  EventClass cls;
  std::string_view module;
  std::string_view name;
};
struct UnknownKind {};

// classifyKind: the one reading of the kind grammar.
using KindOf = std::variant<const KernelKind*, ModuleKind, UnknownKind>;
[[nodiscard]] KindOf classify_kind(std::string_view kind);

[[nodiscard]] std::span<const KernelKind> kernel_kinds();
[[nodiscard]] const KernelKind& kernel(Kernel k);
[[nodiscard]] const KernelKind* find_kernel(std::string_view name);

[[nodiscard]] std::span<const PortOp> port_ops();
[[nodiscard]] const PortOp* find_op(std::string_view port, std::string_view op);
[[nodiscard]] std::string_view port_name(Port p);

// The kinds the executor appends itself, which a director never does.
[[nodiscard]] constexpr bool executor_appends(Kernel k) {
  return k == Kernel::director_resolved || k == Kernel::run_completed || k == Kernel::run_failed ||
         k == Kernel::run_cancelled;
}
[[nodiscard]] constexpr bool is_terminal(Kernel k) {
  return k == Kernel::run_completed || k == Kernel::run_failed || k == Kernel::run_cancelled;
}

}  // namespace corbits
