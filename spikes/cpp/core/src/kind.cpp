#include "corbits/kind.hpp"

#include <algorithm>
#include <array>

#include "corbits/shapes.hpp"

namespace corbits {
namespace {

namespace d = shapes::data;
namespace o = shapes::op;
using enum EventClass;

// PortOps: one row per op.
constexpr std::array kPortOps = {
    PortOp{Port::inference, "inference", "complete", false, "intent.inference.complete", "outcome.inference.complete",
           &o::inference_complete_issued, &o::inference_complete_output, &o::inference_complete_output},
    PortOp{Port::tools, "tools", "run", false, "intent.tools.run", "outcome.tools.run", &o::tools_run_issued,
           &o::tools_run_output, &o::tools_run_output},
    PortOp{Port::tools, "tools", "list", true, "intent.tools.list", "outcome.tools.list", &o::tools_list_issued,
           &o::tools_list_output, &o::tools_list_output},
    PortOp{Port::messaging, "messaging", "send", false, "intent.messaging.send", "outcome.messaging.send",
           &o::messaging_send_issued, &o::messaging_send_output, &o::messaging_send_output},
    PortOp{Port::access, "access", "decide", true, "intent.access.decide", "outcome.access.decide",
           &o::access_decide_issued, &o::access_decide_output, &o::access_decide_output},
    PortOp{Port::secrets, "secrets", "resolve", true, "intent.secrets.resolve", "outcome.secrets.resolve",
           &o::secrets_resolve_issued, &o::secrets_resolve_output, &o::secrets_resolve_output},
    PortOp{Port::secrets, "secrets", "seal", true, "intent.secrets.seal", "outcome.secrets.seal",
           &o::secrets_seal_issued, &o::secrets_seal_output, &o::secrets_seal_recorded},
    PortOp{Port::isolation, "isolation", "start", false, "intent.isolation.start", "outcome.isolation.start",
           &o::isolation_start_issued, &o::isolation_start_output, &o::isolation_start_output},
    PortOp{Port::isolation, "isolation", "deliver", true, "intent.isolation.deliver", "outcome.isolation.deliver",
           &o::isolation_deliver_issued, &o::isolation_deliver_output, &o::isolation_deliver_output},
    PortOp{Port::isolation, "isolation", "call", false, "intent.isolation.call", "outcome.isolation.call",
           &o::isolation_call_issued, &o::isolation_call_output, &o::isolation_call_output},
    PortOp{Port::isolation, "isolation", "stop", true, "intent.isolation.stop", "outcome.isolation.stop",
           &o::isolation_stop_issued, &o::isolation_stop_output, &o::isolation_stop_output},
};

constexpr const PortOp* op(std::size_t i) {
  return &kPortOps[i];
}

// Every kernel kind, its class and its payload.
constexpr std::array kKernelKinds = {
    KernelKind{Kernel::run_started, "run.started", decision, &d::run_started, nullptr},
    KernelKind{Kernel::director_resolved, "director.resolved", decision, &d::director_resolved, nullptr},
    KernelKind{Kernel::run_completed, "run.completed", decision, &d::run_completed, nullptr},
    KernelKind{Kernel::run_failed, "run.failed", decision, &d::run_failed, nullptr},
    KernelKind{Kernel::run_cancelled, "run.cancelled", decision, &d::run_cancelled, nullptr},
    KernelKind{Kernel::cancel_propagated, "cancel.propagated", decision, &d::cancel_propagated, nullptr},
    KernelKind{Kernel::step_started, "step.started", decision, &d::step_started, nullptr},
    KernelKind{Kernel::step_completed, "step.completed", decision, &d::step_completed, nullptr},
    KernelKind{Kernel::step_failed, "step.failed", decision, &d::step_failed, nullptr},
    KernelKind{Kernel::step_skipped, "step.skipped", decision, &d::step_skipped, nullptr},
    KernelKind{Kernel::step_attempt_scheduled, "step.attemptScheduled", decision, &d::step_attempt_scheduled, nullptr},
    KernelKind{Kernel::signal_awaited, "signal.awaited", decision, &d::signal_awaited, nullptr},
    KernelKind{Kernel::signal_abandoned, "signal.abandoned", decision, &d::signal_abandoned, nullptr},
    KernelKind{Kernel::gate_opened, "gate.opened", decision, &d::gate_opened, nullptr},
    KernelKind{Kernel::gate_cleared, "gate.cleared", decision, &d::gate_cleared, nullptr},
    KernelKind{Kernel::child_spawned, "child.spawned", decision, &d::child_spawned, nullptr},
    KernelKind{Kernel::child_cancel_requested, "child.cancelRequested", decision, &d::child_cancel_requested, nullptr},
    KernelKind{Kernel::message_sent, "message.sent", decision, &d::message_sent, nullptr},
    KernelKind{Kernel::turn_appended, "turn.appended", decision, &d::turn_appended, nullptr},
    KernelKind{Kernel::turn_compacted, "turn.compacted", decision, &d::turn_compacted, nullptr},
    KernelKind{Kernel::usage_recorded, "usage.recorded", decision, &d::usage_recorded, nullptr},
    KernelKind{Kernel::checkpoint, "checkpoint", decision, &d::checkpoint, nullptr},
    KernelKind{Kernel::timer_set, "timer.set", decision, &d::timer_set, nullptr},
    KernelKind{Kernel::timer_cleared, "timer.cleared", decision, &d::timer_cleared, nullptr},
    KernelKind{Kernel::values_erased, "values.erased", decision, &d::values_erased, nullptr},
    KernelKind{Kernel::input_message, "input.message", input, &d::input_message, nullptr},
    KernelKind{Kernel::input_signal, "input.signal", input, &d::input_signal, nullptr},
    KernelKind{Kernel::input_cancel, "input.cancel", input, &d::input_cancel, nullptr},
    KernelKind{Kernel::input_timer, "input.timer", input, &d::input_timer, nullptr},
    KernelKind{Kernel::input_answer, "input.answer", input, &d::input_answer, nullptr},
    KernelKind{Kernel::input_child_ended, "input.childEnded", input, &d::input_child_ended, nullptr},
    KernelKind{Kernel::input_refused, "input.refused", input, &d::input_refused, nullptr},
    KernelKind{Kernel::intent_inference_complete, "intent.inference.complete", intent, nullptr, op(0)},
    KernelKind{Kernel::outcome_inference_complete, "outcome.inference.complete", outcome, nullptr, op(0)},
    KernelKind{Kernel::intent_tools_run, "intent.tools.run", intent, nullptr, op(1)},
    KernelKind{Kernel::outcome_tools_run, "outcome.tools.run", outcome, nullptr, op(1)},
    KernelKind{Kernel::intent_tools_list, "intent.tools.list", intent, nullptr, op(2)},
    KernelKind{Kernel::outcome_tools_list, "outcome.tools.list", outcome, nullptr, op(2)},
    KernelKind{Kernel::intent_messaging_send, "intent.messaging.send", intent, nullptr, op(3)},
    KernelKind{Kernel::outcome_messaging_send, "outcome.messaging.send", outcome, nullptr, op(3)},
    KernelKind{Kernel::intent_access_decide, "intent.access.decide", intent, nullptr, op(4)},
    KernelKind{Kernel::outcome_access_decide, "outcome.access.decide", outcome, nullptr, op(4)},
    KernelKind{Kernel::intent_secrets_resolve, "intent.secrets.resolve", intent, nullptr, op(5)},
    KernelKind{Kernel::outcome_secrets_resolve, "outcome.secrets.resolve", outcome, nullptr, op(5)},
    KernelKind{Kernel::intent_secrets_seal, "intent.secrets.seal", intent, nullptr, op(6)},
    KernelKind{Kernel::outcome_secrets_seal, "outcome.secrets.seal", outcome, nullptr, op(6)},
    KernelKind{Kernel::intent_isolation_start, "intent.isolation.start", intent, nullptr, op(7)},
    KernelKind{Kernel::outcome_isolation_start, "outcome.isolation.start", outcome, nullptr, op(7)},
    KernelKind{Kernel::intent_isolation_deliver, "intent.isolation.deliver", intent, nullptr, op(8)},
    KernelKind{Kernel::outcome_isolation_deliver, "outcome.isolation.deliver", outcome, nullptr, op(8)},
    KernelKind{Kernel::intent_isolation_call, "intent.isolation.call", intent, nullptr, op(9)},
    KernelKind{Kernel::outcome_isolation_call, "outcome.isolation.call", outcome, nullptr, op(9)},
    KernelKind{Kernel::intent_isolation_stop, "intent.isolation.stop", intent, nullptr, op(10)},
    KernelKind{Kernel::outcome_isolation_stop, "outcome.isolation.stop", outcome, nullptr, op(10)},
};

// The enum indexes the table: a row out of place would misname a kind.
constexpr bool rows_in_order() {
  for (std::size_t i = 0; i < kKernelKinds.size(); ++i) {
    if (static_cast<std::size_t>(kKernelKinds[i].id) != i) return false;
  }
  for (const auto& k : kKernelKinds) {
    if (k.op != nullptr && k.name != (k.cls == intent ? k.op->intent_kind : k.op->outcome_kind)) return false;
  }
  return true;
}
static_assert(rows_in_order());

constexpr std::string_view kPortNames[kPortCount] = {"inference", "tools",   "messaging",
                                                     "access",    "secrets", "isolation"};

}  // namespace

std::span<const KernelKind> kernel_kinds() {
  return kKernelKinds;
}
const KernelKind& kernel(Kernel k) {
  return kKernelKinds[static_cast<std::size_t>(k)];
}

const KernelKind* find_kernel(std::string_view name) {
  auto it = std::find_if(kKernelKinds.begin(), kKernelKinds.end(), [&](const KernelKind& k) { return k.name == name; });
  return it == kKernelKinds.end() ? nullptr : &*it;
}

std::span<const PortOp> port_ops() {
  return kPortOps;
}

const PortOp* find_op(std::string_view port, std::string_view name) {
  auto it = std::find_if(kPortOps.begin(), kPortOps.end(),
                         [&](const PortOp& o) { return o.port_name == port && o.name == name; });
  return it == kPortOps.end() ? nullptr : &*it;
}

std::string_view port_name(Port p) {
  return kPortNames[static_cast<std::size_t>(p)];
}

KindOf classify_kind(std::string_view kind) {
  if (const auto* k = find_kernel(kind)) return k;
  auto colon = kind.find(':');
  if (colon == std::string_view::npos) return UnknownKind{};
  // A module's kind is <module>:<name>, behind intent., outcome. or input.
  // for those classes; the module's name may not be a class's own.
  EventClass cls = decision;
  auto head = kind.substr(0, colon);
  for (auto [prefix, c] :
       {std::pair{std::string_view("intent."), intent}, std::pair{std::string_view("outcome."), outcome},
        std::pair{std::string_view("input."), input}}) {
    if (head.starts_with(prefix)) {
      head.remove_prefix(prefix.size());
      cls = c;
      break;
    }
  }
  auto name = kind.substr(colon + 1);
  if (!shape::is_module_name(head) || !shape::is_local_name(name)) return UnknownKind{};
  return ModuleKind{cls, head, name};
}

}  // namespace corbits
