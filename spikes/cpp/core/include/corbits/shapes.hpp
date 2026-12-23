// The protocol's shapes, as data.
// Each is defined once in shapes.cpp, constexpr, from the tables of the
// documents; the kinds and ops tables (kind.cpp) point at them.
#pragma once

#include "corbits/shape.hpp"

namespace corbits::shapes {

using shape::Shape;

extern const Shape kAny;
extern const Shape kId;
extern const Shape kName;
extern const Shape kTime;
extern const Shape kNonEmpty;
extern const Shape kPrincipal;
extern const Shape kFailure;
extern const Shape kProof;
extern const Shape kBlobs;
extern const Shape kSigs;
extern const Shape kTurn;
extern const Shape kGateAnswer;

// The payload of each kernel kind, `Data.<kind>`.
namespace data {
extern const Shape run_started, director_resolved, run_completed, run_failed, run_cancelled, cancel_propagated;
extern const Shape step_started, step_completed, step_failed, step_attempt_scheduled, step_skipped;
extern const Shape timer_set, timer_cleared, values_erased;
extern const Shape signal_awaited, signal_abandoned, gate_opened, gate_cleared;
extern const Shape child_spawned, child_cancel_requested, message_sent;
extern const Shape turn_appended, turn_compacted, usage_recorded, checkpoint;
extern const Shape input_message, input_signal, input_cancel, input_timer, input_answer, input_child_ended;
extern const Shape input_refused;
// The four module wrappers (§3.8), closed but for their one slot.
extern const Shape module_decision, module_intent, module_outcome, module_input;
}  // namespace data

// Each driven op's issued input (what an intent records), the input the
// port receives where it differs, its output and its recorded output.
namespace op {
extern const Shape inference_complete_issued, inference_complete_output;
extern const Shape tools_run_issued, tools_run_output;
extern const Shape tools_list_issued, tools_list_output;
extern const Shape messaging_send_issued, messaging_send_output;
extern const Shape access_decide_issued, access_decide_output;
extern const Shape secrets_resolve_issued, secrets_resolve_output;
extern const Shape secrets_seal_issued, secrets_seal_output, secrets_seal_recorded;
extern const Shape isolation_start_issued, isolation_start_output;
extern const Shape isolation_deliver_issued, isolation_deliver_output;
extern const Shape isolation_call_issued, isolation_call_output;
extern const Shape isolation_stop_issued, isolation_stop_output;
}  // namespace op

}  // namespace corbits::shapes
