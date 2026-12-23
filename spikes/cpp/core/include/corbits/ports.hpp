// The ports an executor is given, as this core needs them.
//
// The stores (log, lease, inbox) and the clock, ids and ticks answer when
// called: on a device they are memory or flash, and over a network the
// adapter blocks on its socket. The driven ports are the asynchronous ones:
// a call is started and answered later through its Reply, which is what
// lets one thread keep several calls in flight.
//
// A store that cannot answer yet, and will not block, answers `pending`
// where it may: the executor asks the same request again on a later pump,
// and does nothing more of the run until it is answered.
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

#include "corbits/event.hpp"
#include "corbits/json.hpp"
#include "corbits/kind.hpp"
#include "corbits/result.hpp"

namespace corbits {

// --- logStore (§4.1) ---

// `unavailable`: it cannot be told whether the batch landed. `pending`: it
// is still being appended.
enum class AppendError : std::uint8_t { lease_lost, sequence_conflict, duplicate_event, unavailable, pending };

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
  // All of `events` or none. A batch already there whole is a retry,
  // answered as it was.
  virtual Result<Appended, AppendError> append(const AppendRequest& request) = 0;
  // The run's events from `from_seq` on, as stored: a spilled value's place
  // holds its empty form, and the executor's blob store the value. An event of a format it cannot read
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

// How a renewal came out: `lost`, another holds the lease or none does;
// `unconfirmed`, the store could not be asked, and it may still be held.
enum class Renewal : std::uint8_t { renewed, lost, unconfirmed, pending };

class Lease {
 public:
  virtual ~Lease() = default;
  virtual Acquired acquire(std::string_view run_id, std::string_view executor_id, std::uint32_t ttl_ms) = 0;
  virtual Renewal renew(std::string_view run_id, std::int64_t lease, std::uint32_t ttl_ms) = 0;
  // False when it cannot be told whether the lease was given back: the
  // executor then keeps it, to renew when it next takes the run.
  virtual bool release(std::string_view run_id, std::int64_t lease, bool unfinished) = 0;
};

// --- inbox (§4.3) ---

class Inbox {
 public:
  virtual ~Inbox() = default;
  // Up to `max` queued inputs, each a NewInput { kind, data, blobs? } as
  // stored, without removing them.
  virtual Result<std::vector<json::Shared>, Failure> pull(std::string_view run_id, std::size_t max) = 0;
  virtual void ack(std::string_view run_id, std::span<const std::string> input_ids) = 0;
};

// --- blobs (§3.7) ---

struct PutBlob {
  std::string blob;  // its name, `sha256-<hex>`
  std::uint64_t size = 0;
};

// What a read gave: the content's whole size, and how much was written.
struct BlobPart {
  std::uint64_t size = 0;
  std::size_t length = 0;
};

class BlobStore {
 public:
  virtual ~BlobStore() = default;
  // Keeps `content` in the run under a name of its own.
  virtual Result<PutBlob, Failure> put(std::string_view run_id, std::string_view content) = 0;
  // Writes the content from `offset` on into `into`, as much as fits. A
  // blob the run does not hold fails with code `absent`.
  virtual Result<BlobPart, Failure> get(std::string_view run_id, std::string_view blob, std::uint64_t offset,
                                        std::span<std::uint8_t> into) = 0;
  // A blob whole as it is stored, its salt first, for a reader that checks
  // it against its name; none when the run does not hold it.
  virtual Result<std::optional<std::string>, Failure> stored(std::string_view run_id, std::string_view blob) = 0;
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

// The bytes of a run as one call reaches them. A port may keep it past the
// call, and use it from whichever thread its blob store may be used from.
class CallBytes {
 public:
  CallBytes(BlobStore* blobs, std::string run_id) : blobs_(blobs), run_id_(std::move(run_id)) {}

  // Reads a blob the input names, a range at a time, into the caller's
  // buffer; `absent` when the run does not hold it.
  Result<BlobPart, Failure> read(std::string_view blob, std::uint64_t offset, std::span<std::uint8_t> into) const;

  // Bytes to answer with: the descriptor to put in the output, as JSON
  // members, `"blob":..,"mediaType":..,"size":..`. The executor puts them
  // into the run once the call answers, and names them in the output.
  std::string hand(std::string bytes, std::string_view media_type);

  // The output with every descriptor of handed bytes naming the blob they
  // were put as. The executor's, once the call answered.
  Result<json::Shared, Failure> put_handed(json::Shared output);

 private:
  BlobStore* blobs_;
  std::string run_id_;
  std::vector<std::string> handed_;
};

struct PortCall {
  CallId id;
  const PortOp* op;         // a kernel port's; null for a module's
  std::string_view module;  // the module's name, empty for a kernel port's
  std::string_view name;    // the op's own name, `run` or `charge`
  json::Shared input;       // hydrated
  json::Shared context;     // PortContext
  std::string_view intent_id;
  std::shared_ptr<CallBytes> bytes;
};

// What answers calls: the driven ports, or one module's ops.
class Adapter {
 public:
  virtual ~Adapter() = default;
  // Starts a call; the answer comes through `reply`, now or later.
  virtual void call(const PortCall& call, Reply reply) = 0;
  // The call's signal: stop, and answer. The run waits for the answer, which
  // is `aborted`, or tells of an effect that landed as the signal came. Only
  // an executor that is stopped, or lost the run's lease, drops it.
  virtual void abort(CallId id) = 0;
};

class DrivenPorts : public Adapter {
 public:
  [[nodiscard]] virtual bool serves(Port port) const = 0;
};

// What serves a module's ops.
class ModuleAdapter : public Adapter {
 public:
  [[nodiscard]] virtual std::string_view name() const = 0;
  [[nodiscard]] virtual bool serves(std::string_view op) const = 0;
};

}  // namespace corbits
