// Durable functions as an author writes them, driven by the real executor on
// the memory stores. The rows (testee/durable.cpp) hold the engine to its
// rules; this holds the C++ API, and what only a language can get wrong.
#include "corbits/durable.hpp"

#include <functional>
#include <map>

#include "corbits/clock.hpp"
#include "corbits/executor.hpp"
#include "corbits/memory.hpp"
#include "corbits/refs.hpp"
#include "corbits/values.hpp"
#include "harness.hpp"

using namespace corbits;
using durable::Context;
using durable::Flow;
using durable::Value;

namespace {

constexpr std::int64_t kEpoch = 1767225600000;  // 2026-01-01T00:00:00Z

struct ManualTicks final : Ticks {
  std::uint64_t now = 0;
  std::uint64_t now_ms() override { return now; }
};

Value doc(std::string text) {
  return *json::parse_shared(std::move(text));
}

// Tools answered by a function of the test's, each call written down.
struct Tools final : DrivenPorts {
  std::function<std::string(std::string_view name, int nth)> answer;
  std::vector<std::string> calls;
  std::map<std::string, int, std::less<>> counts;

  bool serves(Port port) const override { return port == Port::tools; }
  void call(const PortCall& call, Reply reply) override {
    auto asked = *call.input.value().find("call");
    std::string name(asked.find_string("name").value_or(""));
    calls.push_back(name + json::to_string(*asked.find("arguments")));
    auto said = answer(name, ++counts[name]);
    if (said.empty()) return;  // never answers: its process dies first
    if (said.front() == '!') {
      reply(doc(R"({"ok":false,"error":{"message":"no","code":")" + said.substr(1) + "\"}}"));
    } else {
      reply(doc(R"({"ok":true,"output":{"result":{"callId":)" + json::to_string(*asked.find("id")) + R"(,"content":)" +
                said + "}}}"));
    }
  }
  void abort(CallId) override {}
};

// A module with one op, and a port for it that never answers.
constexpr shape::Shape kAnything = shape::any();
constexpr ModuleOpSpec kCharge[] = {{"charge", &kAnything, &kAnything}};
constexpr ModuleSpec kPayments = {.name = "payments", .ops = kCharge};
struct Payments final : Module {
  const ModuleSpec& spec() const override { return kPayments; }
  State init() const override { return json::null(); }
  State reduce(const Value& state, const ModuleEvent&, const RunState&) const override { return state; }
};
struct Hanging final : ModuleAdapter {
  std::vector<Reply> asked;
  std::string_view name() const override { return kPayments.name; }
  bool serves(std::string_view) const override { return true; }
  void call(const PortCall&, Reply reply) override { asked.push_back(std::move(reply)); }
  void abort(CallId) override {}
};

// One run of one function, over the executors that take it up in turn.
struct World {
  ManualTicks ticks;
  TickClock clock{ticks, kEpoch};
  MemoryLogStore log;
  MemoryLease lease;
  MemoryInbox inbox;
  CountingIds ids{"t"};
  Tools tools;

  explicit World(std::string payload = "null") {
    tools.answer = [](std::string_view, int) { return R"("ok")"; };
    auto granted = std::get<Granted>(lease.acquire("run", "node", 30000));
    auto event = make_event({"run", 1, ids.next(), clock.now(), std::nullopt, {"node", granted.lease}}, "run.started",
                            R"({"directorRef":"f","trigger":{"type":"manual","payload":)" + payload + "}}");
    if (event) (void)log.append({"run", 0, granted.lease, std::span<const Event>(&*event, 1)});
    (void)lease.release("run", granted.lease, true);
  }

  // Drives the run to its end with an executor for each time it wakes, as a
  // node does: a run at rest is let go, and its next timer wakes it. Stops
  // after `wakes` of them; whether the run ended.
  bool drive(const durable::Function& function, int wakes = 100,
             const std::optional<std::vector<Director*>>& children = std::nullopt) {
    for (; wakes > 0; --wakes) {
      durable::DurableDirector director({.ref = "f", .hash = "h1", .function = function, .children = children});
      Directors directors({&director});
      Executor executor({.executor_id = ids.next(),
                         .log = log,
                         .lease = lease,
                         .inbox = inbox,
                         .clock = clock,
                         .ids = ids,
                         .ticks = ticks,
                         .directors = directors,
                         .driven = &tools});
      auto handle = executor.run("run");
      while (handle && !handle->done() && executor.pump()) {
      }
      if (!handle || !handle->done()) return false;
      if (handle->result().status != RunOutcome::idle) return handle->result().status == RunOutcome::done;
      fire_next_timer();
    }
    return false;
  }
  // Drives the run under `director` until it stands, and stops the executor
  // with whatever call is in flight.
  void drive_and_stop(Director& director, std::vector<ModuleAdapter*> ports) {
    Directors directors({&director});
    Executor executor({.executor_id = ids.next(),
                       .log = log,
                       .lease = lease,
                       .inbox = inbox,
                       .clock = clock,
                       .ids = ids,
                       .ticks = ticks,
                       .directors = directors,
                       .driven = &tools,
                       .modules = std::move(ports)});
    auto handle = executor.run("run");
    while (handle && !handle->done() && executor.pump()) {
    }
    executor.stop();
    while (executor.pump()) {
    }
  }
  void fire_next_timer() {
    auto s = state();
    const TimerView* next = nullptr;
    for (const auto& t : s.timers) {
      if (!t.fired && (next == nullptr || t.at < next->at)) next = &t;
    }
    if (next == nullptr) return;
    ticks.now = static_cast<std::uint64_t>(*instant_ms(next->at) - kEpoch);
    auto data =
        json::object({{"inputId", json::text("_timer-" + next->timer_id)}, {"timerId", json::text(next->timer_id)}});
    inbox.push("run", json::object({{"kind", json::text("input.timer")}, {"data", data}}));
  }

  RunState state() {
    RunState s;
    const Module* modules[] = {&durable::module()};
    auto events = *log.read("run", 1);
    for (const auto& e : events) (void)reduce_with(s, modules, e);
    return s;
  }
  Result<durable::Reading, Failure> read() { return durable::read(*log.read("run", 1)); }
  std::string kinds() {
    std::string out;
    auto events = *log.read("run", 1);
    for (const auto& e : events) out += std::string(out.empty() ? "" : " ") + std::string(e.kind());
    return out;
  }
  // The run's output or the failure it ended with, as JSON.
  std::string ended() {
    auto events = *log.read("run", 1);
    auto data = events.back().data();
    if (auto output = data.find("output")) return json::to_string(read_ref(*output->find_string("ref"))->value());
    auto error = data.find("error");
    return error ? "failed " + std::string(error->find_string("code").value_or("")) : std::string(events.back().kind());
  }
};

// --- the functions ---

Flow<Value> price(Context& run, Value sku) {
  auto quote = co_await run.call("quote", json::object({{"sku", sku}})).retry({.attempts = 3, .backoff_ms = 1000});
  co_return quote;
}

Flow<Value> order(Context& run, Value input) {
  // A part of a function is a function; its failure is a value where asked.
  auto lamp = co_await price(run, input);
  auto both = co_await run.all(run.call("pack", json::object({})), run.call("label", json::object({})));
  auto won = co_await run.race(durable::racer("slow", run.sleep(60000)), durable::racer("now", run.sleep(1000)));
  co_return json::object({{"lamp", lamp}, {"both", json::array(both)}, {"won", json::text(won.winner)}});
}

Flow<Value> charged(Context& run, Value) {
  co_await run.call("charge", json::object({}))
      .undo(durable::Undo::call("refund", json::object({})).output_as("charge"));
  auto shipped = co_await durable::caught(run.call("ship", json::object({})));
  if (!shipped) co_return Err{failure("not-shipped", shipped.error().message)};
  co_return *shipped;
}

// Takes one of two bookings back itself, and goes on.
Flow<Value> rebooked(Context& run, Value) {
  auto book = [&](std::string where) {
    return run.call("book", json::object({{"where", json::text(where)}}))
        .named(where)
        .undo(durable::Undo::call("cancel", json::object({})).output_as("booking"));
  };
  co_await book("oslo");
  co_await book("rome");
  auto cancelled = co_await run.undo("oslo");
  auto again = co_await durable::caught(run.undo("oslo").named("again"));
  auto unknown = co_await durable::caught(run.undo("paris"));
  if (!again || unknown) co_return Err{failure("test", "one undo is made once, and one of no step is refused")};
  if (!json::equal(again->value(), cancelled.value())) co_return Err{failure("test", "it gave another output")};
  co_return Err{failure("no-hotel", "no hotel")};
}

// Counts the frames alive, and asks for a step while it is destroyed.
struct Guard {
  Context& run;
  int& alive;
  Guard(Context& r, int& n) : run(r), alive(n) { ++alive; }
  Guard(const Guard&) = delete;
  Guard& operator=(const Guard&) = delete;
  ~Guard() {
    --alive;
    run.clean_up(tidy(run));
  }
  static Flow<Value> tidy(Context& run) { co_return co_await run.call("tidy", json::object({})); }
};

Flow<Value> guarded(Context& run, int& alive) {
  Guard guard(run, alive);
  co_return co_await run.call("never", json::object({}));
}

}  // namespace

int main() {
  test::Suite suite("durable");

  {
    World w(R"("lamp")");
    w.tools.answer = [](std::string_view name, int nth) {
      if (name == "quote") return std::string(nth == 1 ? "!down" : R"({"cents":12})");
      return std::string(R"("done")");
    };
    suite.check(w.drive(order), "a function runs to its end", w.kinds());
    suite.check(w.ended() == R"({"lamp":{"cents":12},"both":["done","done"],"won":"now"})", "and gives its output",
                w.ended());
    suite.check(w.tools.counts["quote"] == 2, "a step that failed was tried again");
    auto read = w.read();
    suite.check(read && read->phase == durable::Phase::ended && read->waiting.empty() && read->owed.empty(),
                "and its run reads as ended");
  }
  {
    World w(R"("lamp")");
    auto first = w.drive(order, 1);  // its race's sleeps are set, and its executor is gone
    auto calls = w.tools.calls.size();
    suite.check(!first && calls == 3, "an executor stops while the function sleeps", w.kinds());
    suite.check(w.drive(order), "another goes on", w.kinds());
    suite.check(w.tools.calls.size() == calls, "and calls nothing twice");
  }
  {
    World w;
    w.tools.answer = [](std::string_view name, int) {
      return std::string(name == "ship" ? "!lost" : R"({"id":"ch-1"})");
    };
    suite.check(w.drive(charged), "a function that fails ends", w.kinds());
    suite.check(w.ended() == "failed not-shipped", "with the failure it returned", w.ended());
    suite.check(w.tools.calls.back() == R"(refund{"charge":{"id":"ch-1"}})", "once what it did is undone",
                w.tools.calls.back());
  }
  {
    World w;
    int alive = 0;
    auto done = w.drive(
        [&](Context& run, Value) -> Flow<Value> {
          return [](Context& r, int& n) -> Flow<Value> {
            auto won = co_await r.race(durable::racer("never", guarded(r, n)), durable::racer("sleep", r.sleep(1000)));
            co_return json::text(won.winner);
          }(run, alive);
        },
        5);
    suite.check(alive == 0, "every frame is destroyed at the end of a decision");
    suite.check(w.kinds().find("cancel.propagated") != std::string::npos, "the loser is let go", w.kinds());
    suite.check(w.tools.counts["tidy"] == 0, "and what its destructor asks for is not begun");
    suite.check(done, "and the run ends", w.kinds());
  }
  {
    World w;
    w.tools.answer = [](std::string_view name, int nth) {
      return std::string(name == "book" ? (nth == 1 ? R"("b-1")" : R"("b-2")") : R"("gone")");
    };
    suite.check(w.drive(rebooked) && w.ended() == "failed no-hotel", "a function takes a step back itself", w.ended());
    suite.check(w.tools.calls.size() == 4 && w.tools.calls[2] == R"(cancel{"booking":"b-1"})" &&
                    w.tools.calls[3] == R"(cancel{"booking":"b-2"})",
                "and what it took back is not undone again", w.kinds());
  }
  {
    // A call that is lost may have been made: only an idempotent step is
    // tried again, and the reader names what may stand.
    World w;
    w.tools.answer = [](std::string_view, int) { return std::string("!timeout"); };
    auto twice = [](Context& run, Value) -> Flow<Value> {
      durable::Retry retry{.attempts = 4, .backoff_ms = 1000, .max_backoff_ms = 1500};
      auto once = co_await durable::caught(run.call("once", json::object({})).retry(retry));
      auto again = co_await durable::caught(run.call("again", json::object({})).retry(retry).idempotent());
      co_return json::array(std::vector{json::boolean(once.ok()), json::boolean(again.ok())});
    };
    suite.check(w.drive(twice) && w.tools.counts["once"] == 1 && w.tools.counts["again"] == 4,
                "a step in doubt is made again only where it is idempotent", w.kinds());
    suite.check(w.ticks.now >= 4000 && w.ticks.now < 5000, "its waits stop doubling where it says",
                std::to_string(w.ticks.now));
    auto read = w.read();
    suite.check(read && read->doubted == std::vector<std::string>{"once", "again"}, "and the reader names both");
  }
  {
    // What no log could hold is refused where it is asked, and may be caught.
    World w;
    auto refused = [](Context& run, Value) -> Flow<Value> {
      auto a = co_await durable::caught(run.call("t", json::number(1)));
      auto b = co_await durable::caught(run.until("tomorrow"));
      auto c = co_await durable::caught(run.sleep(std::int64_t{1} << 52));
      auto d = co_await durable::caught(run.now().retry({.attempts = 0}));
      auto e = co_await durable::caught(run.input("input.durable:stop"));
      bool any = a || b || c || d || e;
      co_return json::boolean(any);
    };
    suite.check(w.drive(refused) && w.ended() == "false", "an ask no log could hold is refused", w.ended());
    suite.check(w.kinds().find("step.started") == std::string::npos, "and begins no step", w.kinds());
  }
  {
    // What the code lacks is told from a fault of the function's own.
    World w;
    auto lacking = [](Context& run, Value) -> Flow<Value> {
      auto code = [](const Result<Value, Failure>& r) {
        return json::text(r ? "none" : r.error().code.value_or("threw"));
      };
      auto a = co_await durable::caught(run.op("payments", "charge", json::object({})));
      auto b = co_await durable::caught(run.input("input.payments:receipt"));
      auto c = co_await durable::caught(run.child("kid", json::null()));
      auto undone = run.call("t", json::object({})).undo(durable::Undo::child("kid", json::null()));
      auto d = co_await durable::caught(std::move(undone));
      auto e = co_await durable::caught(run.child("kid", json::null()).timeout_ms(0));
      auto f = co_await durable::caught(run.signal("input.message"));
      auto unnamed = durable::Undo::call("u", json::object({})).output_as("");
      auto g = co_await durable::caught(run.call("t", json::object({})).undo(std::move(unnamed)));
      co_return json::array(std::vector{code(a), code(b), code(c), code(d), code(e), code(f), code(g)});
    };
    suite.check(w.drive(lacking, 100, std::vector<Director*>{}) &&
                    w.ended() == R"(["not-carried","not-carried","not-carried","not-carried","threw","threw","threw"])",
                "a step the code does not carry is refused as such", w.ended());
    suite.check(w.kinds().find("step.started") == std::string::npos, "and begins no step", w.kinds());
  }
  {
    // Ops in flight outlive their module in the code: each still ends, in a
    // decision of its own, and the steps that asked for them are held.
    World w;
    auto charged_twice = [](Context& run, Value) -> Flow<Value> {
      auto one = [](Context& r) -> Flow<Value> {
        auto paid = co_await durable::caught(r.op("payments", "charge", json::null()));
        co_return json::text(paid ? "paid" : paid.error().code.value_or("threw"));
      };
      std::vector<Flow<Value>> both;
      both.push_back(one(run));
      both.push_back(one(run));
      co_return json::array(co_await run.all(std::move(both)));
    };
    Payments payments;
    Hanging port;
    durable::DurableDirector before({.ref = "f", .hash = "h0", .function = charged_twice, .modules = {&payments}});
    w.drive_and_stop(before, {&port});
    suite.check(port.asked.size() == 2 && w.state().in_flight.size() == 2, "two ops are left in flight", w.kinds());
    suite.check(w.drive(charged_twice) && w.ended() == R"(["interrupted","interrupted"])",
                "and both end under code without their module", w.kinds() + " " + w.ended());
  }
  {
    // A log another wrote may hold any record: it is named, and ends nothing.
    std::vector<std::string> records = {R"(3)",
                                        R"({"n":1,"call":[]})",
                                        R"({"n":1,"call":{},"retry":{"only":[1]},"undo":{"call":{},"outputAs":7}})",
                                        R"({"n":1,"call":{},"undo":null})",
                                        R"({"n":1e300,"call":{},"timeoutMs":1e300,"retry":{"attempts":"x"}})",
                                        R"({"n":1,"later":7,"call":{"tool":"t","with":{},"later":7}})"};
    std::vector<Event> log;
    auto add = [&](std::string_view kind, const std::string& data) {
      auto seq = static_cast<std::int64_t>(log.size()) + 1;
      auto event = make_event(
          {"run", seq, "e" + std::to_string(seq), "2026-01-01T00:00:00.000Z", std::nullopt, {"x", 1}}, kind, data);
      suite.check(event.ok(), "an event of a malformed record is an event", data);
      if (event) log.push_back(std::move(*event));
    };
    add("run.started", R"({"directorRef":"f","trigger":{"type":"manual","payload":null}})");
    add("director.resolved", R"({"directorRef":"f","directorHash":"h","modules":[{"name":"durable","version":1}]})");
    for (const auto& record : records) {
      add("step.started", json::to_string(json::object({{"stepId", json::text("s" + std::to_string(log.size()))},
                                                        {"attempt", json::number(1)},
                                                        {"input", json_ref(doc(record).value())}})
                                              .value()));
    }
    auto read = durable::read(log);
    suite.check(read && read->unread == std::vector<std::string>{"s2", "s3", "s4", "s5", "s6"} &&
                    read->waiting == std::vector<std::string>{"s7"},
                "a record that cannot be read is named, and one with keys nobody names is read");
  }
  {
    World w;
    auto nothing = [](Context& run, Value) -> Flow<Value> {
      co_return (co_await run.race(std::vector<durable::Racer<Value>>{})).value;
    };
    suite.check(w.drive(nothing) && w.ended() == "failed not-a-step", "a race of nobody fails the run", w.ended());
  }

  {
    auto read = durable::read({});
    suite.check(!read && read.error().code == "no-durable-module", "a log of no durable function is refused");
  }

  for (std::string_view iso : {"2026-01-01T00:00:00.000Z", "2024-02-29T12:30:00.250Z"}) {
    auto ms = instant_ms(iso);
    suite.check(ms && iso_time(*ms) == iso, "an instant reads back", iso);
  }
  suite.check(!instant_ms("tomorrow"), "what is no instant does not");
  suite.check(durable::step_id(std::string(300, 'x')).size() <= 128, "a long name is made to fit an id");
  return suite.finish();
}
