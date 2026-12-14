// The ports an executor is given, as this core needs them.
//
// The stores (log, lease, inbox) and the clock, ids and ticks answer when
// called: on a device they are memory or flash, and over a network the
// adapter blocks on its socket. The driven ports are the asynchronous ones:
// a call is started and answered later through its Reply, which is what
// lets one thread keep several calls in flight.
#pragma once

#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "intx/event.hpp"
#include "intx/json.hpp"
#include "intx/kind.hpp"
#include "intx/result.hpp"

namespace intx {

// --- logStore (§4.1) ---

enum class AppendError : std::uint8_t { lease_lost, sequence_conflict, duplicate_event, unavailable };

struct AppendRequest {
  std::string_view run_id;
  std::optional<std::int64_t> expected_seq;  // absent only on a fencing append
  std::int64_t lease = 0;
  std::span<const Event> events;  // each already carries the seq it expects
};

struct Appended {
  std::int64_t head = 0;
  bool owed = false;
};

class LogStore {
 public:
  virtual ~LogStore() = default;
  virtual Result<Appended, AppendError> append(const AppendRequest& request) = 0;
  // The run's events from `from_seq` on. An event of a format it cannot read
  // fails the read with a Failure coded unsupported-format.
  virtual Result<std::vector<Event>, Failure> read(std::string_view run_id, std::int64_t from_seq) = 0;
};

// --- lease (§4.2) ---

struct Granted {
  std::int64_t lease = 0;
};
struct HeldBy {
  std::string executor_id;
};
struct Retired {};
using Acquired = std::variant<Granted, HeldBy, Retired>;

class Lease {
 public:
  virtual ~Lease() = default;
  virtual Acquired acquire(std::string_view run_id, std::string_view executor_id, std::uint32_t ttl_ms) = 0;
  // False when the lease was lost, or the renewal could not be confirmed.
  virtual bool renew(std::string_view run_id, std::int64_t lease, std::uint32_t ttl_ms) = 0;
  virtual void release(std::string_view run_id, std::int64_t lease, bool unfinished) = 0;
};

// --- inbox (§4.3) ---

class Inbox {
 public:
  virtual ~Inbox() = default;
  // Up to `max` queued inputs, each a NewInput { kind, data }, without
  // removing them.
  virtual Result<std::vector<json::Shared>, Failure> pull(std::string_view run_id, std::size_t max) = 0;
  virtual void ack(std::string_view run_id, std::span<const std::string> input_ids) = 0;
};

// --- time and ids ---

class Clock {
 public:
  virtual ~Clock() = default;
  virtual std::string now() = 0;  // an IsoTime, for `at`
};

class Ids {
 public:
  virtual ~Ids() = default;
  virtual std::string next() = 0;  // an Id, for event and intent ids
};

// Monotonic milliseconds, for the lease's renewal: never wall time.
class Ticks {
 public:
  virtual ~Ticks() = default;
  virtual std::uint64_t now_ms() = 0;
};

// --- driven ports (§4.4) ---

using CallId = std::uint64_t;

// A driven call's answer: a PortResult as JSON, { ok, output } or
// { ok, error }, or what the adapter failed with.
struct PortThrew {
  std::string message;
};
using Answer = std::variant<json::Shared, PortThrew>;

struct Settled {
  CallId id;
  Answer answer;
};

// Where a run collects the answers of its calls. A call answered after its
// run let go of it finds the queue gone and its answer is dropped.
using SettleQueue = std::deque<Settled>;

class Reply {
 public:
  Reply(std::weak_ptr<SettleQueue> queue, CallId id) : queue_(std::move(queue)), id_(id) {}
  void operator()(Answer answer) const {
    if (auto q = queue_.lock()) q->push_back({id_, std::move(answer)});
  }

 private:
  std::weak_ptr<SettleQueue> queue_;
  CallId id_;
};

struct PortCall {
  CallId id;
  const PortOp* op;
  json::Shared input;    // the port input, hydrated
  json::Shared context;  // PortContext
  std::string_view intent_id;
};

class DrivenPorts {
 public:
  virtual ~DrivenPorts() = default;
  [[nodiscard]] virtual bool serves(Port port) const = 0;
  // Starts a call; the answer comes through `reply`, now or later.
  virtual void call(const PortCall& call, Reply reply) = 0;
  // The call's signal: the run no longer waits for its answer.
  virtual void abort(CallId id) = 0;
};

}  // namespace intx
