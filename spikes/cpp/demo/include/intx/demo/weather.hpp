// A small agent to run the core with: it asks a model about the weather,
// runs the one tool the model calls, and replies, as the golden log
// `agent-tool-call` does. With it, a model and a tool that answer in
// memory, and a way to start a run, a device or a worker has everything a
// run needs. Built like the core: no exceptions, no RTTI.
#pragma once

#include <cstdint>
#include <deque>
#include <string>
#include <string_view>
#include <vector>

#include "intx/director.hpp"
#include "intx/executor.hpp"
#include "intx/ports.hpp"

namespace intx::demo {

inline constexpr std::string_view kWeatherRef = "weather";
inline constexpr std::string_view kWeatherHash = "sha256-cpp-weather";
inline constexpr std::string_view kReply = "It is 18C and sunny in Paris.";

// The weather agent, under a ref of its operator's choosing.
class WeatherDirector final : public Director {
 public:
  explicit WeatherDirector(std::string ref = std::string(kWeatherRef)) : ref_(std::move(ref)) {}
  [[nodiscard]] std::string_view ref() const override { return ref_; }
  [[nodiscard]] std::string_view hash() const override { return kWeatherHash; }
  Decision decide(const RunState& state, const Cause& cause) override;

 private:
  std::string ref_;
};

// Resolves the weather agent under each ref it is given, and nothing else.
class WeatherDirectors final : public Directors {
 public:
  WeatherDirectors() : WeatherDirectors(std::vector<std::string>{std::string(kWeatherRef)}) {}
  explicit WeatherDirectors(const std::vector<std::string>& refs) {
    for (const auto& ref : refs) directors_.emplace_back(ref);
  }
  Director* resolve(std::string_view ref, std::optional<std::string_view>) override {
    for (auto& d : directors_) {
      if (d.ref() == ref) return &d;
    }
    return nullptr;
  }

 private:
  std::deque<WeatherDirector> directors_;
};

// inference and tools, answering at once: the model calls the weather tool
// until the conversation holds its result, then replies. A model that
// hangs never answers, which is how a crash mid-call is staged.
class FakePorts final : public DrivenPorts {
 public:
  FakePorts(Clock& clock, bool model_hangs) : clock_(clock), model_hangs_(model_hangs) {}
  [[nodiscard]] bool serves(Port port) const override { return port == Port::inference || port == Port::tools; }
  void call(const PortCall& call, Reply reply) override;
  void abort(CallId) override {}

 private:
  Clock& clock_;
  bool model_hangs_;
};

// An IsoTime from a tick count: a device without a set clock stamps events
// with the time since some epoch it was told.
class TickClock final : public Clock {
 public:
  TickClock(Ticks& ticks, std::int64_t epoch_ms) : ticks_(ticks), epoch_ms_(epoch_ms) {}
  std::string now() override;

 private:
  Ticks& ticks_;
  std::int64_t epoch_ms_;
};

// `prefix-1`, `prefix-2`, ...: unique for as long as the prefix is, so the
// prefix carries a nonce the host draws at boot (its random number
// generator), never the clock, which a device without one repeats from
// one boot to the next.
class CountingIds final : public Ids {
 public:
  explicit CountingIds(std::string prefix) : prefix_(std::move(prefix)) {}
  std::string next() override { return prefix_ + "-" + std::to_string(++n_); }

 private:
  std::string prefix_;
  std::uint64_t n_ = 0;
};

// One weather run, start to end, on the memory stores and the fake ports:
// what the device's main does, and the desktop's smoke test.
struct DemoReport {
  RunResult result;
  std::int64_t events = 0;
  std::size_t log_bytes = 0;   // the events as JSON
  std::size_t held_bytes = 0;  // their documents as held in memory
  bool every_event_valid = false;
  std::string reply;
};
DemoReport run_demo(Ticks& ticks, std::int64_t epoch_ms);

// What a node does to start a run: run.started at seq 1
// under a lease it then releases unfinished, since the started decision is
// owed. False when the store refused it.
bool start_run(LogStore& log, Lease& lease, Clock& clock, Ids& ids, std::string_view run_id, std::string_view question);

}  // namespace intx::demo
