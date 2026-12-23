// The executor: drives a director over the ports.
//
// It is single-threaded and cooperative. `run` starts taking a run as far
// as it can go and returns a handle at once; `pump` then moves every run
// until each waits on the world (a driven call to answer, an empty inbox).
// The caller owns the loop: a device's main task, a desktop worker's poll,
// or a test's scripted world. Nothing here blocks, sleeps or reads a clock
// of its own: time comes from Ticks, and the stores answer when called or
// when asked again.
#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/director.hpp"
#include "corbits/ports.hpp"
#include "corbits/result.hpp"

namespace corbits {

// FNV-1a 64 of the UTF-8 bytes, as 16 lowercase hex digits.
[[nodiscard]] constexpr std::uint64_t fnv1a64(std::string_view text) {
  std::uint64_t h = 0xcbf29ce484222325ULL;
  for (char c : text) {
    h ^= static_cast<unsigned char>(c);
    h *= 0x100000001b3ULL;
  }
  return h;
}
static_assert(fnv1a64("sc-1") == 0xf85ebc18b5f21031ULL);
[[nodiscard]] std::string fnv1a64_hex(std::string_view text);

enum class RunOutcome : std::uint8_t {
  done,        // it ended, and every call of it was answered
  idle,        // it waits on the world: an input, a timer or a person
  busy,        // another executor holds its lease
  lost,        // its lease was lost, or the executor was stopped
  unresolved,  // no director this executor holds decides it
  refused,     // this executor cannot take it as it stands: `refusal` says why
};
[[nodiscard]] std::string_view to_string(RunOutcome o);

struct RunResult {
  RunOutcome status;
  std::int64_t head;
  std::optional<Failure> refusal;  // with refused: why
};

struct ExecutorOptions {
  std::string executor_id;
  LogStore& log;
  Lease& lease;
  Inbox& inbox;
  Clock& clock;
  Ids& ids;
  Ticks& ticks;
  const Resolver& directors;
  DrivenPorts* driven = nullptr;  // the driven ports given, or none
  // The run's bytes and spilled values. Without one, a log that names a
  // value its state still holds is refused.
  BlobStore* blobs = nullptr;
  std::vector<ModuleAdapter*> modules{};  // what serves the ops of modules
  std::uint32_t lease_ttl_ms = 30000;
  // Set only on a node that is the sole executor of its runs: a run whose
  // ref it holds at no version is failed `director-not-found`, not left for
  // another executor.
  bool fail_unresolved = false;
};

class Task;

// What `run` hands back: the run's result once it has one.
class RunHandle {
 public:
  explicit RunHandle(std::shared_ptr<const Task> task) : task_(std::move(task)) {}
  [[nodiscard]] bool done() const;
  [[nodiscard]] const RunResult& result() const;

 private:
  std::shared_ptr<const Task> task_;
};

class Executor {
 public:
  explicit Executor(ExecutorOptions options);
  ~Executor();
  Executor(const Executor&) = delete;
  Executor& operator=(const Executor&) = delete;

  // Refused once stop() was called.
  Result<RunHandle, Failure> run(std::string_view run_id);
  // Moves every run until each waits on the world; true when any moved.
  bool pump();
  // Halts every run in progress: each returns lost, its calls aborted and
  // its lease released unfinished.
  void stop();
  // Whether any run has yet to return.
  [[nodiscard]] bool working() const;

  struct Shared;

 private:
  std::unique_ptr<Shared> shared_;
};

}  // namespace corbits
