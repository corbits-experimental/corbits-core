// Level 4: the executor against every scenario, a runner written from that section: the scenario's log
// checked and appended, its director, driven ports and lease scripted, its
// steps performed with the world answering only at rest, and the log,
// calls, releases, inbox and results compared.
//
// Rest is exact here: the executor is pumped, so the executors rest when a
// pump moves none of them. Time is the runner's: Ticks advance only while
// a step awaits a run, which is how a renewal comes due.
#include <filesystem>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include "fixtures.hpp"
#include "harness.hpp"
#include "intx/executor.hpp"
#include "intx/memory.hpp"
#include "intx/transition.hpp"

namespace fs = std::filesystem;
using namespace intx;

namespace {

constexpr std::string_view kRunId = "run-1";

json::Shared parse(std::string text) {
  return *json::parse_shared(std::move(text));
}

// --- matching ---

bool is_text_matcher(json::Value v) {
  return v.is_object() && v.size() == 1 && v.find("$text");
}

bool text_matches(json::Value matcher, json::Value got) {
  if (!got.is_string()) return false;
  for (auto part : matcher.find("$text")->items()) {
    if (got.string().find(part.string()) == std::string_view::npos) return false;
  }
  return true;
}

bool exact(json::Value want, json::Value got) {
  if (is_text_matcher(want)) return text_matches(want, got);
  if (want.type() != got.type()) return false;
  switch (want.type()) {
    case json::Type::object:
      if (want.size() != got.size()) return false;
      for (auto m : want.members()) {
        auto g = got.find(m.key);
        if (!g || !exact(m.value, *g)) return false;
      }
      return true;
    case json::Type::array: {
      if (want.size() != got.size()) return false;
      auto g = got.items().begin();
      for (auto w : want.items()) {
        if (!exact(w, *g++)) return false;
      }
      return true;
    }
    default: return json::equal(want, got);
  }
}

bool partial(json::Value pattern, json::Value got) {
  if (pattern.is_object() && pattern.size() == 1 && pattern.find("$exact")) return exact(*pattern.find("$exact"), got);
  if (is_text_matcher(pattern)) return text_matches(pattern, got);
  if (pattern.is_object()) {
    if (!got.is_object()) return false;
    for (auto m : pattern.members()) {
      auto g = got.find(m.key);
      if (!g || !partial(m.value, *g)) return false;
    }
    return true;
  }
  if (pattern.is_array()) {
    if (!got.is_array() || pattern.size() != got.size()) return false;
    auto g = got.items().begin();
    for (auto p : pattern.items()) {
      if (!partial(p, *g++)) return false;
    }
    return true;
  }
  return json::equal(pattern, got);
}

// --- the world ---

struct World;

// The runner's lease (§7, "The lease").
class ScenarioLease final : public Lease {
 public:
  explicit ScenarioLease(std::int64_t first) : next_(first) {}
  Acquired acquire(std::string_view, std::string_view executor_id, std::uint32_t) override {
    if (holder_) return HeldBy{owners_[*holder_]};
    auto lease = next_++;
    owners_[lease] = std::string(executor_id);
    holder_ = lease;
    return Granted{lease};
  }
  bool renew(std::string_view, std::int64_t lease, std::uint32_t) override { return holder_ == lease; }
  void release(std::string_view, std::int64_t lease, bool unfinished) override {
    releases.emplace_back(owners_[lease], unfinished);
    if (holder_ == lease) holder_.reset();
  }
  void expire() { holder_.reset(); }
  std::vector<std::pair<std::string, bool>> releases;

 private:
  std::int64_t next_;
  std::optional<std::int64_t> holder_;
  std::map<std::int64_t, std::string> owners_;
};

struct CallRecord {
  std::string executor, port, op, intent_id;
  json::Shared input, context;
  bool aborted = false;
};

enum class Due : std::uint8_t { at_rest, held, never };

struct Pending {
  std::size_t record;
  std::optional<Reply> reply;
  Due due;
  json::Shared script;  // { answer } or { throws }
  bool answered = false;
};

struct World {
  fs::path name;
  json::Value scenario;
  std::vector<std::string> problems;
  std::vector<CallRecord> calls;
  std::vector<Pending> pending;                 // one per call, in the order made
  std::map<std::string, std::size_t> calls_of;  // calls made per intent id
  std::uint64_t ms = 0;

  void problem(std::string p) { problems.push_back(std::move(p)); }

  void answer(Pending& p) {
    p.answered = true;
    auto script = p.script.value();
    if (auto threw = script.find_string("throws")) {
      (*p.reply)(PortThrew{std::string(*threw)});
    } else {
      (*p.reply)(p.script.at(*script.find("answer")));
    }
  }
};

class ScriptedPorts final : public DrivenPorts {
 public:
  ScriptedPorts(World& world, std::string executor, std::set<Port> served)
      : world_(world), executor_(std::move(executor)), served_(std::move(served)) {}

  bool serves(Port port) const override { return served_.contains(port); }

  void call(const PortCall& call, Reply reply) override {
    auto& w = world_;
    w.calls.push_back({executor_, std::string(call.op->port_name), std::string(call.op->name),
                       std::string(call.intent_id), call.input, call.context, false});
    Pending p{w.calls.size() - 1, std::move(reply), Due::never, {}};
    auto n = w.calls_of[std::string(call.intent_id)]++;
    auto scripts = w.scenario.find("calls");
    auto script = scripts ? scripts->find(call.intent_id) : std::nullopt;
    if (script && script->is_array()) {
      std::optional<json::Value> nth;
      std::size_t i = 0;
      for (auto s : script->items()) {
        if (i++ == n) nth = s;
      }
      script = nth;
    }
    if (!script) {
      w.problem("a call of intent " + std::string(call.intent_id) + " no script answers");
    } else if (script->find("hang")) {
      p.due = Due::never;
    } else {
      p.script = shared_of(*script);
      auto held = script->find("held");
      p.due = held && held->is_bool() && held->boolean() ? Due::held : Due::at_rest;
    }
    by_id_[call.id] = w.pending.size();
    w.pending.push_back(std::move(p));
  }

  void abort(CallId id) override {
    auto it = by_id_.find(id);
    if (it == by_id_.end()) return;
    auto& p = world_.pending[it->second];
    if (p.answered) return;
    p.answered = true;
    world_.calls[p.record].aborted = true;
    (*p.reply)(parse(R"({"ok":false,"error":{"code":"aborted","message":"aborted"}})"));
  }

  json::Shared scenario_doc;

 private:
  json::Shared shared_of(json::Value v) const { return scenario_doc.at(v); }
  World& world_;
  std::string executor_;
  std::set<Port> served_;
  std::map<CallId, std::size_t> by_id_;
};

// The scenario's director: one script of decisions, taken in order by
// whichever executor decides.
struct Script {
  json::Shared doc;
  std::vector<json::Value> decisions;
  std::size_t next = 0;
};

class ScriptedDirector final : public Director {
 public:
  ScriptedDirector(World& world, Script& script, std::string ref, std::string hash)
      : world_(world), script_(script), ref_(std::move(ref)), hash_(std::move(hash)) {}
  std::string_view ref() const override { return ref_; }
  std::string_view hash() const override { return hash_; }

  Decision decide(const RunState& state, const Cause& cause) override {
    if (script_.next >= script_.decisions.size()) {
      world_.problem("decide called past the last decision, on " + std::string(cause_name(cause)));
      return std::vector<Command>{};
    }
    auto n = script_.next++;
    auto d = script_.decisions[n];
    std::string cause_json;
    json::Writer w(cause_json);
    write_cause(w, cause);
    auto got_cause = parse(cause_json);
    if (auto want = d.find("cause"); want && !partial(*want, got_cause.value())) {
      world_.problem("decision " + std::to_string(n) + ": cause " + cause_json + " does not match " +
                     json::to_string(*want));
    }
    if (auto want = d.find("state")) {
      auto got_state = parse(to_json(state));
      if (!partial(*want, got_state.value())) {
        world_.problem("decision " + std::to_string(n) + ": state " + to_json(state) + " does not match " +
                       json::to_string(*want));
      }
    }
    if (auto threw = d.find_string("throws")) return Thrown{std::string(*threw)};
    auto commands = d.find("commands");
    if (!commands) return std::vector<Command>{};
    auto parsed = parse_commands(script_.doc.at(*commands));
    if (!parsed) {
      world_.problem("decision " + std::to_string(n) + ": " + parsed.error());
      return std::vector<Command>{};
    }
    return std::move(parsed).value();
  }

 private:
  World& world_;
  Script& script_;
  std::string ref_, hash_;
};

class ScenarioDirectors final : public Directors {
 public:
  ScenarioDirectors(Director* director, bool fail_unresolved) : director_(director), fail_(fail_unresolved) {}
  Director* resolve(std::string_view ref, std::optional<std::string_view>) override {
    return director_ != nullptr && ref == director_->ref() ? director_ : nullptr;
  }
  bool fail_unresolved(std::string_view) const override { return fail_; }

 private:
  Director* director_;
  bool fail_;
};

class FixedClock final : public Clock {
 public:
  explicit FixedClock(std::string at) : at_(std::move(at)) {}
  std::string now() override { return at_; }

 private:
  std::string at_;
};

class CountingIds final : public Ids {
 public:
  explicit CountingIds(std::string name) : name_(std::move(name)) {}
  std::string next() override { return name_ + "-" + std::to_string(++n_); }

 private:
  std::string name_;
  std::uint64_t n_ = 0;
};

class WorldTicks final : public Ticks {
 public:
  explicit WorldTicks(World& w) : world_(w) {}
  std::uint64_t now_ms() override { return world_.ms; }

 private:
  World& world_;
};

// --- one scenario ---

struct Exec {
  std::string name;
  std::unique_ptr<ScriptedPorts> ports;
  std::unique_ptr<ScriptedDirector> director;
  std::unique_ptr<ScenarioDirectors> directors;
  std::unique_ptr<CountingIds> ids;
  std::unique_ptr<Executor> executor;
  std::optional<RunHandle> last;
};

std::string entries_json(const std::vector<Event>& events, std::size_t from, const std::vector<Event>& all) {
  std::string out;
  json::Writer w(out);
  w.begin_array();
  for (std::size_t i = from; i < events.size(); ++i) {
    const auto& e = events[i];
    w.begin_object().key("seq").integer(e.seq()).key("kind").string(e.kind());
    w.key("actor").begin_object();
    w.key("executorId").string(e.actor().executor_id).key("lease").integer(e.actor().lease).end_object();
    if (auto c = e.causation_id()) {
      for (const auto& x : all) {
        if (x.id() == *c) w.key("cause").integer(x.seq());
      }
    }
    w.key("data").value(e.data()).end_object();
  }
  w.end_array();
  return out;
}

class Runner {
 public:
  Runner(const fs::path& path) {
    world_.name = path.stem();
    doc_ = parse(test::read_file(path));
    world_.scenario = doc_.value();
  }

  std::vector<std::string> run() {
    auto s = world_.scenario;
    clock_ = std::string(*s.find_string("clock"));
    clock_obj_ = FixedClock(clock_);
    ttl_ = static_cast<std::uint32_t>(s.find("leaseTtlMs") ? json::safe_integer(*s.find("leaseTtlMs")).value_or(60000)
                                                           : 60000);
    if (!append_log()) return world_.problems;
    auto d = *s.find("director");
    script_.doc = doc_;
    for (auto x : d.find("decisions")->items()) script_.decisions.push_back(x);

    std::vector<std::pair<json::Value, std::optional<RunHandle>>> results;  // per run step
    std::vector<bool> rejected;
    for (auto step : s.find("steps")->items()) {
      if (auto name = step.find_string("run")) {
        auto& ex = exec(*name);
        auto r = ex.executor->run(kRunId);
        rejected.push_back(!r);
        if (r) ex.last = *r;
        results.emplace_back(*step.find("result"), r ? std::optional<RunHandle>(*r) : std::nullopt);
      } else if (auto push = step.find("push")) {
        inbox_.push(kRunId, doc_.at(*push));
      } else if (auto id = step.find_string("answer")) {
        auto it = std::find_if(world_.pending.begin(), world_.pending.end(), [&](const Pending& p) {
          return !p.answered && p.due == Due::held && world_.calls[p.record].intent_id == *id;
        });
        if (it == world_.pending.end()) {
          world_.problem("no held call of " + std::string(*id) + " to answer");
        } else {
          world_.answer(*it);
        }
      } else if (step.find("expire")) {
        lease_->expire();
      } else if (auto name = step.find_string("await")) {
        auto& ex = exec(*name);
        for (int i = 0; i < 10000 && ex.last && !ex.last->done(); ++i) {
          pump_all();
          if (ex.last->done()) break;
          ++world_.ms;
        }
        if (ex.last && !ex.last->done()) world_.problem("await " + std::string(*name) + ": the run never returned");
      } else if (auto name = step.find_string("stop")) {
        exec(*name).executor->stop();
      }
      rest();
    }
    for (auto& [_, ex] : execs_) ex.executor->stop();

    for (std::size_t i = 0; i < results.size(); ++i) {
      auto& [want, handle] = results[i];
      std::string got = "\"rejects\"";
      if (handle) {
        const auto& r = handle->result();
        got.clear();
        json::Writer w(got);
        w.begin_object().key("status").string(to_string(r.status)).key("head").integer(r.head);
        if (r.refusal) w.key("refusal").begin_object().key("message").string(r.refusal->message).end_object();
        w.end_object();
      }
      if (!exact(want, parse(got).value())) {
        world_.problem("run step " + std::to_string(i) + ": result " + got + ", want " + json::to_string(want));
      }
    }
    compare();
    if (script_.next < script_.decisions.size()) {
      world_.problem(std::to_string(script_.decisions.size() - script_.next) + " decisions never taken");
    }
    return world_.problems;
  }

 private:
  bool append_log() {
    std::int64_t greatest = 0;
    RunState state;
    for (auto entry : world_.scenario.find("log")->items()) {
      auto lease = json::safe_integer(*entry.find("actor")->find("lease")).value_or(0);
      greatest = std::max(greatest, lease);
      auto seq = *json::safe_integer(*entry.find("seq"));
      std::string text;
      json::Writer w(text);
      w.begin_object().key("v").integer(1).key("runId").string(kRunId).key("seq").integer(seq);
      w.key("id").string("e" + std::to_string(seq)).key("at").string(clock_);
      if (auto cause = entry.find("cause")) w.key("causationId").string("e" + json::to_string(*cause));
      w.key("actor").value(*entry.find("actor")).key("kind").value(*entry.find("kind"));
      w.key("data").value(*entry.find("data")).end_object();
      auto e = parse_event(text);
      if (!e) {
        world_.problem("broken scenario: log entry " + std::to_string(seq) + " does not parse");
        return false;
      }
      if (auto f = validate_transition(state, *e)) {
        world_.problem("broken scenario: log entry " + std::to_string(seq) + ": " + f->message);
        return false;
      }
      reduce(state, *e);
      if (!log_.append({kRunId, seq - 1, lease, std::span<const Event>(&*e, 1)})) {
        world_.problem("broken scenario: log entry " + std::to_string(seq) + " refused by the store");
        return false;
      }
      ++log_length_;
    }
    lease_ = std::make_unique<ScenarioLease>(greatest + 1);
    return true;
  }

  Exec& exec(std::string_view name) {
    auto it = execs_.find(std::string(name));
    if (it != execs_.end()) return it->second;
    auto config = *world_.scenario.find("executors")->find(name);
    auto d = *world_.scenario.find("director");
    Exec ex;
    ex.name = std::string(name);
    std::set<Port> served;
    if (auto ports = config.find("ports")) {
      for (auto p : ports->items()) {
        for (const auto& op : port_ops()) {
          if (op.port_name == p.string()) served.insert(op.port);
        }
      }
    } else {
      for (const auto& op : port_ops()) served.insert(op.port);
    }
    ex.ports = std::make_unique<ScriptedPorts>(world_, ex.name, served);
    ex.ports->scenario_doc = doc_;
    auto resolves = config.find("resolves");
    bool resolving = !(resolves && resolves->is_bool() && !resolves->boolean());
    auto hash = config.find_string("hash").value_or(*d.find_string("hash"));
    ex.director =
        std::make_unique<ScriptedDirector>(world_, script_, std::string(*d.find_string("ref")), std::string(hash));
    auto fail = config.find("failUnresolved");
    ex.directors = std::make_unique<ScenarioDirectors>(resolving ? ex.director.get() : nullptr,
                                                       fail && fail->is_bool() && fail->boolean());
    ex.ids = std::make_unique<CountingIds>(ex.name);
    ex.executor = std::make_unique<Executor>(ExecutorOptions{ex.name, log_, *lease_, inbox_, ex.ports.get(),
                                                             *ex.directors, clock_obj_, *ex.ids, ticks_, ttl_});
    return execs_.emplace(ex.name, std::move(ex)).first->second;
  }

  bool pump_all() {
    bool moved = false;
    for (auto& [_, ex] : execs_) moved = ex.executor->pump() || moved;
    return moved;
  }

  // Rest, then answer the earliest call due at rest, one at a time.
  void rest() {
    for (;;) {
      while (pump_all()) {
      }
      auto it = std::find_if(world_.pending.begin(), world_.pending.end(),
                             [](const Pending& p) { return !p.answered && p.due == Due::at_rest; });
      if (it == world_.pending.end()) return;
      world_.answer(*it);
    }
  }

  void compare() {
    auto expect = *world_.scenario.find("expect");
    auto events = *log_.read(kRunId, 1);
    std::set<std::string_view> ids;
    for (std::size_t i = 0; i < events.size(); ++i) {
      const auto& e = events[i];
      if (!ids.insert(e.id()).second) world_.problem("two events share the id " + std::string(e.id()));
      if (i < log_length_) continue;
      if (e.run_id() != kRunId || e.at() != clock_) world_.problem("seq " + std::to_string(e.seq()) + ": envelope");
      if (auto c = e.causation_id()) {
        bool named = std::any_of(events.begin(), events.end(), [&](const Event& x) { return x.id() == *c; });
        if (!named) world_.problem("seq " + std::to_string(e.seq()) + ": its cause names no event");
      }
    }
    auto got_log = entries_json(events, log_length_, events);
    if (!exact(*expect.find("log"), parse(got_log).value())) {
      world_.problem("log:\n    got  " + got_log + "\n    want " + json::to_string(*expect.find("log")));
    }

    if (auto want = expect.find("calls")) {
      std::string got;
      json::Writer w(got);
      w.begin_array();
      for (const auto& c : world_.calls) {
        w.begin_object().key("executor").string(c.executor).key("port").string(c.port).key("op").string(c.op);
        w.key("intentId").string(c.intent_id).key("input").value(c.input.value());
        w.key("context").value(c.context.value()).key("aborted").boolean(c.aborted).end_object();
      }
      w.end_array();
      auto got_calls = parse(got);
      bool same = want->size() == got_calls.value().size();
      auto g = got_calls.value().items().begin();
      for (auto item : want->items()) {
        if (!same) break;
        auto call = *g++;
        for (auto m : item.members()) {
          auto field = call.find(m.key);
          if (!field || !exact(m.value, *field)) same = false;
        }
      }
      if (!same) world_.problem("calls:\n    got  " + got + "\n    want " + json::to_string(*want));
    }

    if (auto want = expect.find("releases")) {
      std::string got;
      json::Writer w(got);
      w.begin_array();
      for (const auto& [executor, unfinished] : lease_->releases) {
        w.begin_object().key("executor").string(executor).key("unfinished").boolean(unfinished).end_object();
      }
      w.end_array();
      if (!exact(*want, parse(got).value())) {
        world_.problem("releases: got " + got + ", want " + json::to_string(*want));
      }
    }

    if (auto want = expect.find("inbox")) {
      std::string got;
      json::Writer w(got);
      w.begin_array();
      auto queued = inbox_.pull(kRunId, 1000);
      for (const auto& input : *queued) {
        w.string(input.value().find("data")->find_string("inputId").value_or(""));
      }
      w.end_array();
      if (!exact(*want, parse(got).value())) world_.problem("inbox: got " + got + ", want " + json::to_string(*want));
    }
  }

  World world_;
  json::Shared doc_;
  std::string clock_;
  std::uint32_t ttl_ = 60000;
  MemoryLogStore log_;
  MemoryInbox inbox_;
  std::unique_ptr<ScenarioLease> lease_;
  std::size_t log_length_ = 0;
  Script script_;
  std::map<std::string, Exec> execs_;
  FixedClock clock_obj_{""};
  WorldTicks ticks_{world_};
};

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  fs::path root = argv[1];
  std::string only = argc > 2 ? argv[2] : "";
  test::Suite suite("scenarios");
  int passed = 0, total = 0;
  for (const auto& path : test::files_in(root / "scenarios", ".json")) {
    if (!only.empty() && path.stem() != only) continue;
    ++total;
    Runner runner(path);
    auto problems = runner.run();
    std::string detail;
    for (const auto& p : problems) detail += "\n  " + p;
    if (suite.check(problems.empty(), path.stem().string(), detail)) ++passed;
  }
  suite.note(std::to_string(passed) + " of " + std::to_string(total) + " scenarios pass");
  return suite.finish();
}
