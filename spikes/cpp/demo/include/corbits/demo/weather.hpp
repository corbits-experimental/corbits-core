// A small agent to run the core with: it asks a model about the weather,
// runs the one tool the model calls, and replies, as the golden log
// `agent-tool-call` does. With it, a model and a tool that answer in
// memory, and a way to start a run, a device or a worker has everything a
// run needs. Built like the core: no exceptions, no RTTI.
#pragma once

#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/clock.hpp"
#include "corbits/director.hpp"
#include "corbits/executor.hpp"
#include "corbits/ports.hpp"

namespace corbits::demo {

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

// inference and tools, answering at once: the model calls the weather tool
// until the conversation holds its result, then replies. A model that
// hangs answers only an abort, which is how a crash mid-call is staged.
class FakePorts final : public DrivenPorts {
 public:
  FakePorts(Clock& clock, bool model_hangs) : clock_(clock), model_hangs_(model_hangs) {}
  [[nodiscard]] bool serves(Port port) const override { return port == Port::inference || port == Port::tools; }
  void call(const PortCall& call, Reply reply) override;
  void abort(CallId id) override;

 private:
  Clock& clock_;
  bool model_hangs_;
  std::map<CallId, Reply> hanging_;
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

}  // namespace corbits::demo
