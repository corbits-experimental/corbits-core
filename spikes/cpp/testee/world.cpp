#include "corbits/testee/world.hpp"

#include <algorithm>
#include <deque>
#include <map>
#include <set>

#include "corbits/blobs.hpp"
#include "corbits/clock.hpp"
#include "corbits/executor.hpp"
#include "corbits/memory.hpp"
#include "corbits/testee/match.hpp"
#include "corbits/transition.hpp"

namespace corbits::testee {
namespace {

constexpr std::string_view kRunId = "run-1";
constexpr std::int64_t kTtlMs = 60000;        // a scenario's lease when it names none
constexpr std::uint64_t kPatienceMs = 10000;  // of the world's time, for a run to return
constexpr int kRestSteps = 100000;            // moves without a rest: the executor spins

std::int64_t integer(std::optional<json::Value> v, std::int64_t otherwise = 0) {
  return v ? json::safe_integer(*v).value_or(otherwise) : otherwise;
}
bool truth(std::optional<json::Value> v) {
  return v && v->is_bool() && v->boolean();
}
std::string text(json::Value v, std::string_view key) {
  return std::string(v.find_string(key).value_or(""));
}
json::Shared document(std::string s) {
  return *json::parse_shared(std::move(s), kRowDepth);
}

// How one call of an intent is answered.
struct CallScript {
  json::Shared doc;  // the script whole; none when nothing scripts the call
  [[nodiscard]] std::optional<json::Value> find(std::string_view key) const {
    return doc.empty() ? std::nullopt : doc.value().find(key);
  }
};

struct CallRecord {
  std::string executor, port, op, intent_id;
  json::Shared input, context;
  CallScript script;
  std::optional<Reply> reply;
  std::shared_ptr<CallBytes> bytes;
  bool aborted = false;  // its signal came
  bool done = false;
  bool automatic = false;  // answered at the next rest; otherwise by a step, or never
  bool answers = false;
};

// A scripted value as it is handed over: `{ $repeat: [text, times] }` is a
// long string and `{ $bytes, mediaType, ... }` a block of bytes.
void write_scripted(json::Writer& w, json::Value v, CallBytes* bytes) {
  if (v.is_array()) {
    w.begin_array();
    for (auto item : v.items()) write_scripted(w, item, bytes);
    w.end_array();
    return;
  }
  if (!v.is_object()) {
    w.value(v);
    return;
  }
  if (auto repeat = v.find("$repeat")) {
    auto part = repeat->items().begin();
    std::string whole;
    auto piece = *part++;
    for (auto n = integer(*part); n > 0; --n) whole += piece.string();
    w.string(whole);
    return;
  }
  auto held = v.find_string("$bytes");
  w.begin_object();
  for (auto m : v.members()) {
    if (held && bytes != nullptr && (m.key == "$bytes" || m.key == "mediaType")) continue;
    w.key(m.key);
    write_scripted(w, m.value, bytes);
  }
  if (held && bytes != nullptr) {
    auto handed = document("{" + bytes->hand(from_hex(*held).value(), text(v, "mediaType")) + "}");
    for (auto m : handed.value().members()) w.key(m.key).value(m.value);
  }
  w.end_object();
}
json::Shared scripted(json::Value v, CallBytes* bytes) {
  std::string out;
  json::Writer w(out);
  write_scripted(w, v, bytes);
  return document(std::move(out));
}

// What the world saw of its executors, and the log as its appends were
// answered, which says what may follow them.
struct Book {
  std::deque<CallRecord> calls;
  std::map<std::string, std::deque<CallScript>, std::less<>> scripts;
  std::vector<std::pair<std::string, bool>> releases;
  std::vector<std::string> order, problems;

  bool starting = true;
  RunState state;
  std::set<std::string, std::less<>> stored, inputs;
  std::map<std::string, std::int64_t, std::less<>> intents;
  std::set<std::int64_t> fenced;
  std::map<std::string, std::int64_t, std::less<>> granted;
  std::map<std::string, json::Shared, std::less<>> pushed;

  void problem(std::string what) { problems.push_back(std::move(what)); }

  void appending(const AppendRequest& r) {
    if (starting || r.events.empty() || fenced.contains(r.lease)) return;
    problem("an append of " + std::to_string(r.events.size()) + " under lease " + std::to_string(r.lease) +
            " before its fence was answered ok");
  }

  void appended(const AppendRequest& r) {
    fenced.insert(r.lease);
    if (!starting) {
      auto range = [&] {
        auto first = std::to_string(r.events.front().seq());
        return r.events.size() == 1 ? first : first + "-" + std::to_string(r.events.back().seq());
      };
      order.push_back(r.events.empty() ? "fence" : "log " + range());
    }
    for (const auto& e : r.events) {
      stored.emplace(e.id());
      if (e.cls() == EventClass::input && e.input_id()) inputs.emplace(*e.input_id());
      if (e.cls() == EventClass::intent) intents.emplace(*e.intent_id(), e.seq());
      reduce(state, e);
    }
  }

  [[nodiscard]] std::int64_t seq_of(std::string_view intent_id) const {
    auto it = intents.find(intent_id);
    return it == intents.end() ? 0 : it->second;
  }

  // An input that leaves no record: one the log holds, or the firing of a
  // timer the run no longer waits on.
  [[nodiscard]] bool unrecorded(json::Value input) const {
    auto data = *input.find("data");
    if (state.input_ids.contains(text(data, "inputId"))) return true;
    if (input.find_string("kind") != "input.timer") return false;
    const auto* timer = state.timer(text(data, "timerId"));
    return state.ended() || timer == nullptr || timer->fired;
  }

  void acking(const std::string& id) {
    auto input = pushed.find(id);
    if (inputs.contains(id) || (input != pushed.end() && unrecorded(input->second.value()))) return;
    problem("an ack of " + id + " before the log held it");
  }

  void resolving(const std::string& executor, std::optional<std::string_view> hash) {
    const auto& held = state.status.director_hash ? state.status.director_hash : state.status.start_hash;
    if (hash == held) return;
    // A parked run is resolved under the hash it last went on under too.
    if (hash && hash == state.went_on_under()) return;
    problem(executor + " resolved the director under " + std::string(hash.value_or("no hash")) + ", not " +
            held.value_or("none"));
  }
};

// The run's stores, behind the faults the steps set.
class Stores final : public LogStore, public Inbox, public Lease {
 public:
  Stores(Book& book, std::int64_t last_lease) : book_(book), last_(last_lease) {}

  void set(json::Shared faults) {
    for (auto m : faults.value().members()) faults_[std::string(m.key)] = faults.at(m.value);
  }
  // The holder is let go, as by a lease that ran out.
  void expire() { holder_.reset(); }
  // An event is read back as one of a format this executor does not know.
  void written_under(std::int64_t seq, std::int64_t format) { formats_.emplace(seq, format); }

  Result<Appended, AppendError> append(const AppendRequest& r) override {
    auto fault = mode("logStore.append");
    if (fault && fault->is_string() && fault->string() == "hangs") return Err{AppendError::pending};
    if (fault && fault->is_string() && fault->string() == "rejects") return Err{AppendError::unavailable};
    if (auto result = fault && fault->is_object() ? fault->find("result") : std::nullopt) {
      auto error = result->find_string("error");
      if (error == "LeaseLost") return Err{AppendError::lease_lost};
      if (error == "SequenceConflict") return Err{AppendError::sequence_conflict};
      if (error == "DuplicateEvent") return Err{AppendError::duplicate_event};
      return Appended{integer(result->find("head")), truth(result->find("owed"))};
    }
    book_.appending(r);
    auto appended = log_.append(r);
    if (!appended) return appended;
    book_.appended(r);
    if (fault && fault->is_string() && fault->string() == "owed") appended->owed = true;
    return appended;
  }

  Result<std::vector<Event>, Failure> read(std::string_view run_id, std::int64_t from_seq) override {
    if (rejects("logStore.read")) return Err{failure("port-error", "unreachable")};
    for (auto [seq, format] : formats_) {
      if (seq < from_seq) continue;
      return Err{failure("unsupported-format", "seq " + std::to_string(seq) + ": format " + std::to_string(format) +
                                                   ", and this reader reads up to " + std::to_string(kFormat))};
    }
    return log_.read(run_id, from_seq);
  }

  Result<std::vector<json::Shared>, Failure> pull(std::string_view run_id, std::size_t max) override {
    if (rejects("inbox.pull")) return Err{failure("port-error", "unreachable")};
    return inbox_.pull(run_id, max);
  }
  void ack(std::string_view run_id, std::span<const std::string> ids) override {
    for (const auto& id : ids) book_.acking(id);
    inbox_.ack(run_id, ids);
    for (const auto& id : ids) book_.order.push_back("ack " + id);
  }
  MemoryLogStore& log() { return log_; }
  void push(json::Shared input) {
    book_.pushed.insert_or_assign(text(*input.value().find("data"), "inputId"), input);
    inbox_.push(kRunId, std::move(input));
  }

  Acquired acquire(std::string_view, std::string_view executor_id, std::uint32_t) override {
    if (holder_) return HeldBy{owners_[*holder_]};
    auto lease = ++last_;
    owners_[lease] = std::string(executor_id);
    holder_ = lease;
    book_.granted[std::string(executor_id)] = lease;
    book_.order.emplace_back("acquire");
    return Granted{lease};
  }
  Renewal renew(std::string_view, std::int64_t lease, std::uint32_t) override {
    if (auto fault = mode("lease.renew")) {
      if (fault->is_string() && fault->string() == "hangs") return Renewal::pending;
      if (fault->is_string() && fault->string() == "rejects") return Renewal::unconfirmed;
      if (auto result = fault->find("result")) return truth(result->find("ok")) ? Renewal::renewed : Renewal::lost;
    }
    return holder_ == lease ? Renewal::renewed : Renewal::lost;
  }
  bool release(std::string_view, std::int64_t lease, bool unfinished) override {
    if (rejects("lease.release")) return false;
    book_.releases.emplace_back(owners_[lease], unfinished);
    book_.order.emplace_back("release");
    if (holder_ == lease) holder_.reset();
    return true;
  }

 private:
  std::optional<json::Value> mode(std::string_view op) const {
    auto it = faults_.find(op);
    return it == faults_.end() ? std::nullopt : std::optional(it->second.value());
  }
  bool rejects(std::string_view op) const {
    auto fault = mode(op);
    return fault && fault->is_string() && fault->string() == "rejects";
  }

  Book& book_;
  MemoryLogStore log_;
  MemoryInbox inbox_;
  std::map<std::string, json::Shared, std::less<>> faults_;
  std::map<std::int64_t, std::int64_t> formats_;
  std::int64_t last_;
  std::optional<std::int64_t> holder_;
  std::map<std::int64_t, std::string> owners_;
};

// The run's blobs: those the scenario starts with, as stored, and what is
// put.
class WorldBlobs final : public BlobStore {
 public:
  explicit WorldBlobs(Book& book) : book_(book) {}
  void give(std::string_view blob, std::string stored) { given_.emplace(blob, std::move(stored)); }

  Result<PutBlob, Failure> put(std::string_view run_id, std::string_view content) override {
    book_.order.emplace_back("put");
    return put_.put(run_id, content);
  }
  Result<BlobPart, Failure> get(std::string_view run_id, std::string_view blob, std::uint64_t offset,
                                std::span<std::uint8_t> into) override {
    auto held = given_.find(blob);
    if (held == given_.end()) return put_.get(run_id, blob, offset, into);
    auto content = std::string_view(held->second).substr(kSaltBytes);
    auto range = served_range(content.size(), ByteRange{offset, into.size()});
    auto part = content.substr(range.offset, range.length);
    std::copy(part.begin(), part.end(), into.begin());
    return BlobPart{content.size(), part.size()};
  }
  Result<std::optional<std::string>, Failure> stored(std::string_view run_id, std::string_view blob) override {
    auto held = given_.find(blob);
    if (held == given_.end()) return put_.stored(run_id, blob);
    return std::optional<std::string>(held->second);
  }

 private:
  Book& book_;
  std::map<std::string, std::string, std::less<>> given_;
  std::uint8_t salts_ = 0;
  MemoryBlobStore put_{[this](std::span<std::uint8_t> salt) { std::fill(salt.begin(), salt.end(), ++salts_); }};
};

// What every op of one executor, a kernel port's or a module's, is answered
// by: the scenario's script of its intent.
class Scripted {
 public:
  Scripted(Book& book, std::string executor) : book_(book), executor_(std::move(executor)) {}

  void call(const PortCall& call, Reply reply) {
    CallRecord r;
    r.executor = executor_;
    r.port = std::string(call.op != nullptr ? call.op->port_name : call.module);
    r.op = std::string(call.name);
    r.intent_id = std::string(call.intent_id);
    r.input = call.input;
    r.context = call.context;
    r.bytes = call.bytes;
    r.reply = std::move(reply);
    auto made = executor_ + " called " + r.port + "." + r.op + " for " + r.intent_id;
    auto scripts = book_.scripts.find(call.intent_id);
    if (scripts == book_.scripts.end() || scripts->second.empty()) {
      book_.problem(made + ", unscripted");
    } else {
      r.script = std::move(scripts->second.front());
      scripts->second.pop_front();
      r.answers = !truth(r.script.find("hang"));
      r.automatic = r.answers && !truth(r.script.find("held"));
    }
    if (book_.seq_of(r.intent_id) == 0) book_.problem(made + " before its intent's append was answered ok");
    auto lease = book_.granted.find(executor_);
    if (lease == book_.granted.end() || !book_.fenced.contains(lease->second)) {
      book_.problem(made + " before its fence was answered ok");
    }
    book_.order.push_back("call " + r.intent_id);
    by_id_[call.id] = &book_.calls.emplace_back(std::move(r));
  }

  void abort(CallId id) {
    auto it = by_id_.find(id);
    if (it == by_id_.end() || it->second->done) return;
    auto& r = *it->second;
    r.aborted = true;
    book_.order.push_back("abort " + r.intent_id);
    if (truth(r.script.find("deaf"))) return;
    r.done = true;
    (*r.reply)(document(R"({"ok":false,"error":{"code":"aborted","message":"aborted"}})"));
  }

 private:
  Book& book_;
  std::string executor_;
  std::map<CallId, CallRecord*> by_id_;
};

// Answers a call as its script says.
void deliver(Book& book, CallRecord& r) {
  r.done = true;
  if (!r.aborted) book.order.push_back("answer " + r.intent_id);
  if (auto reads = r.script.find("reads")) {
    std::uint8_t first[1];
    if (auto part = r.bytes->read(text(*reads, "blob"), 0, first); !part) {
      std::string out;
      json::Writer w(out);
      w.begin_object().key("ok").boolean(false).key("error").begin_object();
      w.key("message").string(part.error().message).key("code").string(part.error().code.value_or("port-error"));
      w.end_object().end_object();
      return (*r.reply)(document(std::move(out)));
    }
  }
  if (auto thrown = r.script.find("throws")) return (*r.reply)(PortThrew{std::string(thrown->string())});
  (*r.reply)(scripted(*r.script.find("answer"), r.bytes.get()));
}

class ScriptedPorts final : public DrivenPorts {
 public:
  ScriptedPorts(Scripted& scripted, std::set<Port> served) : scripted_(scripted), served_(std::move(served)) {}
  bool serves(Port port) const override { return served_.contains(port); }
  void call(const PortCall& call, Reply reply) override { scripted_.call(call, std::move(reply)); }
  void abort(CallId id) override { scripted_.abort(id); }

 private:
  Scripted& scripted_;
  std::set<Port> served_;
};

class ScriptedModule final : public ModuleAdapter {
 public:
  ScriptedModule(Scripted& scripted, std::string name, std::set<std::string, std::less<>> ops)
      : scripted_(scripted), name_(std::move(name)), ops_(std::move(ops)) {}
  std::string_view name() const override { return name_; }
  bool serves(std::string_view op) const override { return ops_.contains(op); }
  void call(const PortCall& call, Reply reply) override { scripted_.call(call, std::move(reply)); }
  void abort(CallId id) override { scripted_.abort(id); }

 private:
  Scripted& scripted_;
  std::string name_;
  std::set<std::string, std::less<>> ops_;
};

// One script of decisions, taken in order whichever executor decides.
struct Script {
  std::string ref;
  std::vector<json::Shared> decisions;
  std::size_t taken = 0;
  std::vector<std::unique_ptr<Module>> owned;
  std::vector<const Module*> modules;
};

// The scenario's director under one hash.
class ScriptedDirector final : public Director {
 public:
  ScriptedDirector(Book& book, Script& script, std::string hash)
      : book_(book), script_(script), hash_(std::move(hash)) {}
  std::string_view ref() const override { return script_.ref; }
  std::string_view hash() const override { return hash_; }
  Modules modules() const override { return script_.modules; }

  Decision decide(const RunState& state, const Cause& cause) override;

 private:
  Book& book_;
  Script& script_;
  std::string hash_;
};

Decision ScriptedDirector::decide(const RunState& state, const Cause& cause) {
  auto n = script_.taken++;
  auto which = "decide " + std::to_string(n + 1);
  const Event* event = nullptr;
  if (const auto* input = std::get_if<InputCause>(&cause)) event = &input->event;
  if (const auto* outcome = std::get_if<OutcomeCause>(&cause)) event = &outcome->event;
  if (event != nullptr && book_.stored.contains(event->id())) {
    book_.problem(which + " on " + std::string(event->id()) + ", a cause the log already holds");
  }
  std::string seen;
  json::Writer w(seen);
  write_cause(w, cause);
  if (n >= script_.decisions.size()) {
    book_.problem(which + " is not scripted: " + seen);
    return std::vector<Command>{};
  }
  auto decision = script_.decisions[n].value();
  if (auto miss = mismatch(*decision.find("cause"), document(seen).value(), Matching::subset)) {
    book_.problem(which + ": cause" + *miss);
  }
  if (auto want = decision.find("state")) {
    if (auto miss = mismatch(*want, document(to_json(state)).value(), Matching::subset)) {
      book_.problem(which + ": state" + *miss);
    }
  }
  if (auto thrown = decision.find_string("throws")) return Thrown{std::string(*thrown)};
  auto commands = decision.find("commands");
  if (!commands) return std::vector<Command>{};
  auto parsed = parse_commands(scripted(*commands, nullptr));
  if (!parsed) {
    book_.problem(which + ": " + parsed.error());
    return std::vector<Command>{};
  }
  return std::move(parsed).value();
}

class ScriptedResolver final : public Resolver {
 public:
  ScriptedResolver(Book& book, std::string executor, const Script& script, bool resolves)
      : book_(book), executor_(std::move(executor)), script_(script), resolves_(resolves) {}
  // The current version first, then those kept.
  void hold(std::unique_ptr<ScriptedDirector> director) { held_.push_back(std::move(director)); }

  Director* resolve(std::string_view ref, std::optional<std::string_view> hash) const override {
    book_.resolving(executor_, hash);
    if (!holds(ref)) return nullptr;
    for (const auto& d : held_) {
      if (d->hash() == hash) return d.get();
    }
    return held_.front().get();
  }
  bool holds(std::string_view ref) const override { return resolves_ && ref == script_.ref; }

 private:
  Book& book_;
  std::string executor_;
  const Script& script_;
  bool resolves_;
  std::vector<std::unique_ptr<ScriptedDirector>> held_;
};

struct FixedClock final : Clock {
  std::string at;
  std::string now() override { return at; }
};
struct WorldTicks final : Ticks {
  std::uint64_t ms = 0;
  std::uint64_t now_ms() override { return ms; }
};

struct Member {
  std::unique_ptr<Scripted> scripted;
  std::unique_ptr<ScriptedPorts> ports;
  std::vector<std::unique_ptr<ScriptedModule>> modules;
  std::unique_ptr<ScriptedResolver> resolver;
  std::unique_ptr<CountingIds> ids;
  std::unique_ptr<Executor> executor;
  std::optional<RunHandle> latest;
};

using Broken = std::optional<std::string>;

class Stage {
 public:
  explicit Stage(json::Shared world) : world_(std::move(world)) {}

  Shown play() {
    if (auto broken = begin()) return Err{*broken};
    Broken broken;
    for (auto step : given().find("steps")->items()) {
      if ((broken = perform(step)) || (broken = settle())) break;
    }
    for (auto& [_, member] : members_) member.executor->stop();
    if (broken) return Err{*broken};
    return observed();
  }

 private:
  json::Value given() const { return world_.value(); }

  // Appends the starting log, each event checked as one a node or an
  // executor could have written.
  Broken begin() {
    auto g = given();
    clock_.at = text(g, "clock");
    if (auto calls = g.find("calls")) {
      for (auto m : calls->members()) {
        auto& scripts = book_.scripts[std::string(m.key)];
        if (m.value.is_array()) {
          for (auto s : m.value.items()) scripts.push_back({world_.at(s)});
        } else {
          scripts.push_back({world_.at(m.value)});
        }
      }
    }
    auto director = *g.find("director");
    script_.ref = text(director, "ref");
    for (auto d : director.find("decisions")->items()) script_.decisions.push_back(world_.at(d));
    if (auto modules = director.find("modules")) {
      for (auto name : modules->items()) {
        auto module = make_module(name.string());
        if (!module) return module.error();
        script_.modules.push_back(module->get());
        script_.owned.push_back(std::move(*module));
      }
    }
    if (auto blobs = g.find("blobs")) {
      blobs_ = std::make_unique<WorldBlobs>(book_);
      for (auto m : blobs->members()) {
        auto stored = from_hex(m.value.string());
        if (!stored) return stored.error();
        blobs_->give(m.key, std::move(*stored));
      }
    }
    std::int64_t last = 0;
    for (auto entry : g.find("log")->items()) last = std::max(last, integer(entry.find("actor")->find("lease")));
    stores_ = std::make_unique<Stores>(book_, last);

    RunState state;
    for (auto entry : g.find("log")->items()) {
      auto seq = integer(entry.find("seq"));
      auto start = "start seq " + std::to_string(seq) + ": ";
      std::string out;
      json::Writer w(out);
      w.begin_object().key("v").integer(kFormat).key("runId").string(kRunId).key("seq").integer(seq);
      w.key("id").string("e" + std::to_string(seq)).key("at").string(entry.find_string("at").value_or(clock_.at));
      if (auto cause = entry.find("cause")) w.key("causationId").string("e" + json::to_string(*cause));
      w.key("actor").value(*entry.find("actor")).key("kind").value(*entry.find("kind"));
      w.key("data").value(*entry.find("data"));
      if (auto blobs = entry.find("blobs")) w.key("blobs").value(*blobs);
      w.end_object();
      auto event = parse_event(std::move(out));
      if (!event) return start + joined(event.error().issues);
      if (auto refusal = validate_transition(state, *event)) return start + refusal->message;
      reduce(state, *event);
      if (!stores_->append({kRunId, seq - 1, event->actor().lease, std::span(&*event, 1)})) {
        return start + "the store refused it";
      }
      if (auto v = entry.find("v")) stores_->written_under(seq, integer(*v));
      ++started_with_;
    }
    book_.starting = false;
    return std::nullopt;
  }

  Result<Member*, std::string> member(std::string_view name) {
    if (auto it = members_.find(name); it != members_.end()) return &it->second;
    auto spec = given().find("executors")->find(name);
    if (!spec) return Err{"no executor " + std::string(name)};
    auto executor = std::string(name);
    Member m;
    m.scripted = std::make_unique<Scripted>(book_, executor);
    std::set<Port> served;
    auto ports = spec->find("ports");
    for (const auto& op : port_ops()) {
      bool named = !ports;
      if (ports) {
        for (auto p : ports->items()) named = named || p.string() == op.port_name;
      }
      if (named) served.insert(op.port);
    }
    m.ports = std::make_unique<ScriptedPorts>(*m.scripted, std::move(served));
    std::vector<ModuleAdapter*> adapters;
    if (auto given_adapters = spec->find("adapters")) {
      for (auto a : given_adapters->members()) {
        std::set<std::string, std::less<>> ops;
        if (a.value.is_array()) {
          for (auto op : a.value.items()) ops.emplace(op.string());
        } else if (truth(a.value)) {
          auto module = make_module(a.key);
          if (!module) return Err{module.error()};
          for (const auto& op : (*module)->spec().ops) ops.emplace(op.name);
        }
        m.modules.push_back(std::make_unique<ScriptedModule>(*m.scripted, std::string(a.key), std::move(ops)));
        adapters.push_back(m.modules.back().get());
      }
    }
    auto resolves = spec->find("resolves");
    m.resolver = std::make_unique<ScriptedResolver>(book_, executor, script_, !resolves || truth(resolves));
    auto hash = spec->find_string("hash").value_or(*given().find("director")->find_string("hash"));
    m.resolver->hold(std::make_unique<ScriptedDirector>(book_, script_, std::string(hash)));
    if (auto previous = spec->find("previous")) {
      for (auto h : previous->items()) {
        m.resolver->hold(std::make_unique<ScriptedDirector>(book_, script_, std::string(h.string())));
      }
    }
    m.ids = std::make_unique<CountingIds>(executor);
    m.executor = std::make_unique<Executor>(ExecutorOptions{
        .executor_id = executor,
        .log = *stores_,
        .lease = *stores_,
        .inbox = *stores_,
        .clock = clock_,
        .ids = *m.ids,
        .ticks = ticks_,
        .directors = *m.resolver,
        .driven = m.ports.get(),
        .blobs = blobs_.get(),
        .modules = std::move(adapters),
        .lease_ttl_ms = static_cast<std::uint32_t>(integer(given().find("leaseTtlMs"), kTtlMs)),
        .fail_unresolved = truth(spec->find("failUnresolved")),
    });
    return &members_.emplace(executor, std::move(m)).first->second;
  }

  Broken perform(json::Value step) {
    auto [what, arg] = *step.members().begin();
    if (what == "push") {
      stores_->push(world_.at(arg));
    } else if (what == "answer") {
      auto held = std::find_if(book_.calls.begin(), book_.calls.end(), [&](const CallRecord& r) {
        return r.intent_id == arg.string() && !r.done && !r.automatic && r.answers;
      });
      if (held == book_.calls.end()) {
        book_.problem("no held call of " + std::string(arg.string()) + " to answer");
      } else {
        deliver(book_, *held);
      }
    } else if (what == "expire") {
      if (truth(arg)) stores_->expire();
    } else if (what == "fault") {
      stores_->set(world_.at(arg));
    } else if (what == "wait") {
      return pass(static_cast<std::uint64_t>(integer(arg)), nullptr);
    } else {
      auto m = member(arg.string());
      if (!m) return m.error();
      if (what == "run") {
        auto run = (*m)->executor->run(kRunId);
        if (run) (*m)->latest = *run;
        runs_.push_back(run ? std::optional(*run) : std::nullopt);
      } else if (what == "await") {
        if (!(*m)->latest) return std::nullopt;
        if (auto broken = pass(kPatienceMs, &*(*m)->latest)) return broken;
        if (!(*m)->latest->done()) return "a run never returned";
      } else if (what == "stop") {
        (*m)->executor->stop();
      } else {
        return "no step " + std::string(what);
      }
    }
    return std::nullopt;
  }

  // Lets the world's time pass, a millisecond at a time, each once every
  // executor rests; until `until` returned, when it is given.
  Broken pass(std::uint64_t ms, const RunHandle* until) {
    for (;;) {
      if (auto broken = rest()) return broken;
      if (ms-- == 0 || (until != nullptr && until->done())) return std::nullopt;
      ++ticks_.ms;
    }
  }

  // Rest is exact here: the executors are pumped, so they rest when a pump
  // moves none of them.
  Broken rest() {
    for (int i = 0; i < kRestSteps; ++i) {
      bool moved = false;
      for (auto& [_, m] : members_) moved = m.executor->pump() || moved;
      if (!moved) return std::nullopt;
    }
    return "the executor never rested";
  }

  // Rests, then answers each call due an answer at a rest, by the log order
  // of their intents, resting after each.
  Broken settle() {
    for (;;) {
      if (auto broken = rest()) return broken;
      CallRecord* first = nullptr;
      for (auto& r : book_.calls) {
        if (!r.automatic || r.done) continue;
        if (first == nullptr || book_.seq_of(r.intent_id) < book_.seq_of(first->intent_id)) first = &r;
      }
      if (first == nullptr) return std::nullopt;
      deliver(book_, *first);
    }
  }

  Shown observed() {
    if (script_.taken < script_.decisions.size()) {
      book_.problem(std::to_string(script_.decisions.size() - script_.taken) + " decisions never asked for");
    }
    stores_->set(document(R"({"logStore.read":"answers","inbox.pull":"answers"})"));
    std::string out;
    json::Writer w(out);
    w.begin_object().key("results").begin_array();
    for (const auto& run : runs_) {
      if (!run) {
        w.string("rejects");
        continue;
      }
      if (!run->done()) return Err{std::string("a run never returned")};
      const auto& r = run->result();
      w.begin_object().key("status").string(to_string(r.status)).key("head").integer(r.head);
      if (r.refusal) {
        w.key("refusal").begin_object().key("message").string(r.refusal->message);
        if (r.refusal->code) w.key("code").string(*r.refusal->code);
        w.end_object();
      }
      w.end_object();
    }
    w.end_array().key("log").begin_array();
    write_log(w);
    w.end_array().key("calls").begin_array();
    std::vector<const CallRecord*> calls;
    for (const auto& r : book_.calls) calls.push_back(&r);
    std::stable_sort(calls.begin(), calls.end(), [&](const CallRecord* a, const CallRecord* b) {
      return book_.seq_of(a->intent_id) < book_.seq_of(b->intent_id);
    });
    for (const auto* r : calls) {
      w.begin_object().key("executor").string(r->executor).key("port").string(r->port).key("op").string(r->op);
      w.key("intentId").string(r->intent_id).key("input").value(r->input.value());
      w.key("context").value(r->context.value()).key("aborted").boolean(r->aborted).end_object();
    }
    w.end_array().key("releases").begin_array();
    for (const auto& [executor, unfinished] : book_.releases) {
      w.begin_object().key("executor").string(executor).key("unfinished").boolean(unfinished).end_object();
    }
    w.end_array().key("inbox").begin_array();
    auto queued = stores_->pull(kRunId, 1000);
    for (const auto& input : *queued) w.string(text(*input.value().find("data"), "inputId"));
    w.end_array();
    auto list = [&](std::string_view key, const std::vector<std::string>& items) {
      w.key(key).begin_array();
      for (const auto& item : items) w.string(item);
      w.end_array();
    };
    list("order", book_.order);
    list("problems", book_.problems);
    w.end_object();
    return out;
  }

  // What was appended past the starting log, as a scenario writes it, once
  // the fields filled by rule are checked.
  void write_log(json::Writer& w) {
    MemoryLogStore& log = stores_->log();
    auto events = *log.read(kRunId, 1);
    std::map<std::string_view, std::int64_t> seq_of;
    for (const auto& e : events) seq_of.emplace(e.id(), e.seq());
    if (seq_of.size() != events.size()) book_.problem("an event id repeats");
    for (std::size_t i = started_with_; i < events.size(); ++i) {
      const auto& e = events[i];
      auto broken = [&](std::string what) { book_.problem("seq " + std::to_string(e.seq()) + ": " + std::move(what)); };
      if (e.run_id() != kRunId) broken("run " + std::string(e.run_id()));
      if (e.at() != clock_.at) broken("at " + std::string(e.at()) + ", not the clock's");
      w.begin_object().key("seq").integer(e.seq()).key("kind").string(e.kind());
      w.key("actor").value(*e.root().find("actor"));
      if (auto id = e.causation_id()) {
        auto cause = seq_of.find(*id);
        if (cause == seq_of.end()) {
          broken("causationId " + std::string(*id) + " names no event");
        } else {
          w.key("cause").integer(cause->second);
        }
      }
      w.key("data").value(e.data());
      if (auto blobs = e.root().find("blobs")) w.key("blobs").value(*blobs);
      w.end_object();
    }
  }

  json::Shared world_;
  Book book_;
  Script script_;
  std::unique_ptr<Stores> stores_;
  std::unique_ptr<WorldBlobs> blobs_;
  FixedClock clock_;
  WorldTicks ticks_;
  std::size_t started_with_ = 0;
  std::vector<std::optional<RunHandle>> runs_;  // one per `run` step, in step order
  std::map<std::string, Member, std::less<>> members_;
};

}  // namespace

Shown observe(const json::Shared& world) {
  return Stage(world).play();
}

}  // namespace corbits::testee
