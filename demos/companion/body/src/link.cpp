#include "link.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <functional>
#include <mutex>
#include <optional>
#include <span>
#include <thread>
#include <vector>

#include "intx/demo/weather.hpp"
#include "intx/executor.hpp"
#include "intx/transport.hpp"
#include "sound.hpp"

namespace pip {
namespace {

using namespace intx;

// One hash for every director a body holds: the body's build.
constexpr std::string_view kBodyHash = "sha256-companion-body-1";
constexpr std::string_view kRefs[] = {"face", "say", "screen", "gate"};

// How long the link waits for the UI to hand it something before it moves
// its runs again; and how often it tries a hub it lost.
constexpr auto kStepMs = std::chrono::milliseconds(20);
constexpr std::uint64_t kRetryMs = 1000;
// A call that failed is not yet the hub gone: Wi-Fi loses a packet now and
// then, and the call that waited on it fails. The hub is out of reach once
// calls have failed for this long with none answered between.
constexpr std::uint64_t kLostAfterMs = 3000;
// How long a gate's answer waits for the gate's child to end.
constexpr std::uint64_t kAnswerWithinMs = 2000;
// The mind hears of a wake at most this often: each pick-up shows the
// waking look and plays its ding on the body alone, and a mind told of
// every one would be told the same thing over and over. Boot always tells.
constexpr std::uint64_t kWakeEveryMs = 60'000;

// Each wait on the network, bounded so a hub that went away is found gone
// within a couple of seconds: a lease of the body's lasts one.
constexpr http::Timeouts kTimeouts{.connect_ms = 1500, .send_ms = 1500, .receive_ms = 2000};

constexpr std::string_view kDone = R"({"ok":true,"output":{"result":{"callId":"act","content":"done"}}})";

json::Shared doc(std::string text) { return *json::parse_shared(std::move(text)); }

class SteadyTicks final : public Ticks {
 public:
  std::uint64_t now_ms() override {
    auto since = std::chrono::steady_clock::now() - start_;
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(since).count());
  }

 private:
  std::chrono::steady_clock::time_point start_ = std::chrono::steady_clock::now();
};

std::int64_t wall_ms() {
  auto now = std::chrono::system_clock::now().time_since_epoch();
  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

// What the parent handed the child: the `json:` ref its trigger carries.
std::optional<json::Shared> parent_input(const RunState& state) {
  if (state.status.trigger.empty()) return std::nullopt;
  auto payload = state.status.trigger.value().find("payload");
  auto input = payload ? payload->find("input") : std::nullopt;
  auto ref = input ? input->find_string("ref") : std::nullopt;
  if (!ref || !ref->starts_with("json:")) return std::nullopt;
  auto parsed = json::parse_shared(std::string(ref->substr(5)));
  if (!parsed) return std::nullopt;
  return std::move(*parsed);
}

Command failing(std::string_view message) {
  std::string out;
  json::Writer(out).begin_object().key("message").string(message).end_object();
  return Fail{doc(std::move(out))};
}

std::string unheard(const std::string& why) {
  std::string out;
  json::Writer(out)
      .begin_object()
      .key("ok")
      .boolean(false)
      .key("error")
      .begin_object()
      .key("code")
      .string("unheard")
      .key("message")
      .string(why)
      .end_object()
      .end_object();
  return out;
}

// Every director a body holds is this one under its own ref: it hands its
// input to the tools port as a call of its ref's name, so the work, which
// touches the world, is an intent and an outcome in the child's log, and
// completes when the call does.
class BodyDirector final : public Director {
 public:
  explicit BodyDirector(std::string_view ref) : ref_(ref) {}
  [[nodiscard]] std::string_view ref() const override { return ref_; }
  [[nodiscard]] std::string_view hash() const override { return kBodyHash; }

  Decision decide(const RunState& state, const Cause& cause) override {
    if (std::holds_alternative<Started>(cause)) {
      auto input = parent_input(state);
      if (!input) return std::vector<Command>{failing("a body's run needs its parent's input as a json: ref")};
      std::string call;
      json::Writer w(call);
      w.begin_object().key("call").begin_object().key("id").string("act").key("name").string(ref_);
      w.key("arguments").value(input->value()).end_object().key("grants").begin_array().end_array().end_object();
      return std::vector<Command>{Issue{"tools", "run", doc(std::move(call)), "act-" + std::to_string(state.head)}};
    }
    const auto* outcome = std::get_if<OutcomeCause>(&cause);
    if (outcome == nullptr || !outcome->event.is(Kernel::outcome_tools_run)) return std::vector<Command>{};
    auto result = *outcome->event.data().find("result");
    auto ok = result.find("ok");
    if (ok && ok->is_bool() && ok->boolean()) {
      std::string done;
      json::Writer(done).begin_object().key("ref").string("text:done").end_object();
      return std::vector<Command>{Complete{doc(std::move(done))}};
    }
    auto error = result.find("error");
    auto message = error ? error->find_string("message").value_or("") : "";
    return std::vector<Command>{failing(std::string(ref_) + " failed: " + std::string(message))};
  }

 private:
  std::string_view ref_;
};

class BodyDirectors final : public Directors {
 public:
  BodyDirectors() {
    for (auto ref : kRefs) directors_.emplace_back(ref);
  }
  Director* resolve(std::string_view ref, std::optional<std::string_view>) override {
    for (auto& d : directors_) {
      if (d.ref() == ref) return &d;
    }
    return nullptr;
  }
  [[nodiscard]] std::vector<std::string> refs() const { return {std::begin(kRefs), std::end(kRefs)}; }

 private:
  std::deque<BodyDirector> directors_;
};

using Job = std::function<void()>;

// The tools port, on the link's thread: a call named for a body director is
// that director's work, done on the UI's thread (`work`), and answered when
// the UI says it is done: a line said aloud once the speaker has played its
// sound to the end, a line without sound once it has been shown as long as
// it takes to read.
class BodyTools final : public DrivenPorts {
 public:
  // `work` and `stop` hand a call to the UI's thread, and take it back.
  BodyTools(std::function<void(CallId, json::Shared, std::string)> work, std::function<void(CallId)> stop)
      : work_(std::move(work)), stop_(std::move(stop)) {}
  [[nodiscard]] bool serves(Port port) const override { return port == Port::tools; }

  void call(const PortCall& call, Reply reply) override {
    auto run_id = call.context.value().find_string("runId");
    pending_.push_back({call.id, std::move(reply)});
    work_(call.id, call.input, std::string(run_id.value_or("")));
  }

  // The executor no longer waits for the call: a line stops at once.
  void abort(CallId id) override {
    std::erase_if(pending_, [id](const Pending& p) { return p.id == id; });
    stop_(id);
  }

  // The UI's answer to a call; none once the call was aborted.
  void answer(CallId id, std::string_view result) {
    auto at = std::find_if(pending_.begin(), pending_.end(), [id](const Pending& p) { return p.id == id; });
    if (at == pending_.end()) return;
    at->reply(doc(std::string(result)));
    pending_.erase(at);
  }

 private:
  struct Pending {
    CallId id;
    Reply reply;
  };
  std::function<void(CallId, json::Shared, std::string)> work_;
  std::function<void(CallId)> stop_;
  std::vector<Pending> pending_;
};

}  // namespace

intx::Result<std::shared_ptr<http::Connections>, Failure> connect_to(std::string_view url, bool insecure) {
  // Two: one the recording's put keeps while the person speaks, one the
  // link's calls and the speaker's range reads take in turn.
  return http::Connections::open(url, {.insecure = insecure}, {.timeouts = kTimeouts, .size = 2});
}

struct Link::State {
  LinkOptions options;
  std::shared_ptr<http::Connections> connections;

  // The UI's thread's alone.
  Ui& ui;
  Speaker& speaker;
  std::uint32_t now = 0;
  // A call shown without sound, and when it is done.
  struct Due {
    CallId id;
    std::uint32_t at;
  };
  std::vector<Due> due;
  // The gate's question this body shows: its call, held until the person
  // answers here or the mind withdraws it, and the child run it belongs to.
  struct Asked {
    CallId id;
    std::string run_id;
  };
  std::optional<Asked> asking;
  bool was_idle = true;
  // The recording being put, and the thread putting it.
  std::shared_ptr<Utterance> hearing;
  std::thread putting;

  // Handed between the two threads.
  std::mutex lock;
  std::condition_variable woken;
  std::vector<Job> for_ui, for_link;
  bool stopping = false;
  // A put's answer, and the most it held, once it came.
  struct Put {
    Result<http::Response, Failure> answer;
    std::size_t peak;
  };
  std::optional<Put> put;

  // The link's thread's alone.
  http::Hub hub;
  http::Hub person;
  http::HttpLogStore log{hub};
  http::HttpLease lease{hub};
  http::HttpInbox inbox{hub};
  SteadyTicks ticks;
  std::optional<demo::TickClock> clock;
  demo::CountingIds ids{"body-" + options.nonce};
  BodyTools tools{[this](CallId id, json::Shared input, std::string run_id) {
                    to_ui([this, id, input = std::move(input), run_id = std::move(run_id)] { work(id, input, run_id); });
                  },
                  [this](CallId id) { to_ui([this, id] { stop(id); }); }};
  BodyDirectors directors;
  std::unique_ptr<Executor> executor;
  std::vector<std::pair<std::string, RunHandle>> running;
  std::uint64_t last_claim = 0, next_identity = 0;
  std::uint64_t sent = 0;
  bool wake_owed = false;
  std::optional<std::uint64_t> last_wake;
  // Whether the hub is reached, unknown until a call was answered or the
  // calls failed long enough; and since when they have failed.
  std::optional<bool> reached;
  std::optional<std::uint64_t> failing_since;
  std::string refused;
  std::atomic<Net> net{Net::searching};
  // An answer to a gate, sent once the gate's child has ended, or after
  // kAnswerWithinMs if it does not.
  struct Owed {
    std::string run_id, route, body;
    std::uint64_t since;
  };
  std::optional<Owed> owed;

  std::thread thread;

  State(LinkOptions o, std::shared_ptr<http::Connections> c, Ui& u, Speaker& s)
      : options(std::move(o)),
        connections(std::move(c)),
        ui(u),
        speaker(s),
        hub(connections, options.executor_token),
        person(connections, options.principal_token) {}

  void to_ui(Job job) {
    std::lock_guard guard(lock);
    for_ui.push_back(std::move(job));
  }
  void to_link(Job job) {
    {
      std::lock_guard guard(lock);
      for_link.push_back(std::move(job));
    }
    woken.notify_one();
  }

  // On the UI's thread.
  void work(CallId id, const json::Shared& input, const std::string& run_id);
  void stop(CallId id);
  void settle();
  void reachable(bool yes);

  // On the link's thread.
  void serve();
  void step();
  bool connect();
  void claim();
  void heard();
  void hub_answered(bool yes, const std::string& why);
  bool post(std::string_view route, const std::string& body);
  bool signal(std::string_view name, std::string_view what);

  // An input's id, the same on every retry of one send: the body, what it
  // is, this boot's nonce and a count.
  std::string input_id(std::string_view what) {
    return options.body + "-" + std::string(what) + "-" + options.nonce + "-" + std::to_string(++sent);
  }
};

void Link::State::work(CallId id, const json::Shared& input, const std::string& run_id) {
  auto made = input.value().find("call");
  auto name = made ? made->find_string("name").value_or("") : "";
  auto args = made ? made->find("arguments") : std::nullopt;
  if (!args) {
    to_link([this, id] { tools.answer(id, R"({"ok":false,"error":{"message":"no arguments"}})"); });
    return;
  }
  auto audio = name == "say" ? args->find("audio") : std::nullopt;
  auto blob = audio ? audio->find_string("blob") : std::nullopt;
  auto size = audio ? audio->find("size") : std::nullopt;
  if (blob && size) {
    speaker.enqueue({id, run_id, std::string(*blob), static_cast<std::uint64_t>(json::safe_integer(*size).value_or(0)),
                     std::string(args->find_string("text").value_or("")),
                     std::string(args->find_string("expression").value_or(""))});
    return;
  }
  // The mind's proud face with no line is its cheer for a task done.
  if (name == "face" && args->find_string("expression") == "proud") speaker.chime(Moment::finished);
  // One question at a time: a new gate's replaces the one shown, whose
  // call is done.
  if (name == "gate" && asking) to_link([this, old = asking->id] { tools.answer(old, kDone); });
  auto takes = ui.act(name, *args, now);
  if (takes) {
    due.push_back({id, now + *takes});
  } else {
    asking = Asked{id, run_id};
  }
}

void Link::State::stop(CallId id) {
  speaker.cancel(id, "cancelled");
  std::erase_if(due, [id](const Due& d) { return d.id == id; });
  if (asking && asking->id == id) {
    asking.reset();
    ui.withdraw_gate();
  }
}

void Link::State::settle() {
  if (auto line = speaker.tick()) ui.speak_line(line->text, line->expression);
  bool idle = speaker.idle();
  if (idle && !was_idle) ui.spoken();
  was_idle = idle;
  for (auto& played : speaker.take_ended()) {
    auto result = played.ok ? std::string(kDone) : unheard(played.why);
    to_link([this, id = played.call, result = std::move(result)] { tools.answer(id, result); });
  }
  std::erase_if(due, [this](const Due& d) {
    if (static_cast<std::int32_t>(now - d.at) < 0) return false;
    to_link([this, id = d.id] { tools.answer(id, kDone); });
    return true;
  });
}

// What the person sees of the hub going and coming back.
void Link::State::reachable(bool yes) {
  sound::mark(yes ? "with the hub back" : "with the hub out of reach");
  if (yes) {
    ui.local("idle");
  } else {
    ui.note("My mind is out of reach. Trying again...", "worried");
    speaker.chime(Moment::trouble);
  }
}

// The hub answered a call, or could not be reached: said once, as it
// changes, rather than at every claim.
void Link::State::hub_answered(bool yes, const std::string& why) {
  auto at = ticks.now_ms();
  if (yes) {
    failing_since.reset();
  } else {
    if (!failing_since) failing_since = at;
    if (at - *failing_since < kLostAfterMs) {
      std::fprintf(stderr, "%s: %s\n", options.body.c_str(), why.c_str());
      return;
    }
  }
  if (reached == yes) return;
  bool shown = reached.has_value() || !yes;
  reached = yes;
  net = yes ? Net::connected : Net::lost;
  if (yes) {
    std::fprintf(stderr, "%s: the hub answers\n", options.body.c_str());
  } else {
    std::fprintf(stderr, "%s: the hub is out of reach: %s\n", options.body.c_str(), why.c_str());
  }
  if (shown) to_ui([this, yes] { reachable(yes); });
}

bool Link::State::post(std::string_view route, const std::string& body) {
  auto answer = person.post(route, body);
  if (!answer) {
    hub_answered(false, answer.error().message);
    return false;
  }
  hub_answered(true, "");
  if (answer->status / 100 != 2) {
    std::fprintf(stderr, "%s: %.*s answered %d: %s\n", options.body.c_str(), static_cast<int>(route.size()),
                 route.data(), answer->status, answer->body.c_str());
  }
  return answer->status / 100 == 2;
}

bool Link::State::signal(std::string_view name, std::string_view what) {
  auto id = input_id(what);
  std::string body;
  json::Writer w(body);
  w.begin_object().key("kind").string("input.signal").key("data").begin_object();
  w.key("inputId").string(id).key("signalId").string(id).key("signalName").string(name);
  w.key("payload").begin_object().key("body").string(options.body).end_object().end_object().end_object();
  return post("/runs/" + options.mind_run + "/inputs", body);
}

// The executor, made once the hub has said who the body's credential is;
// a device's clock is set from the hub's answer then.
bool Link::State::connect() {
  if (executor) return true;
  if (ticks.now_ms() < next_identity) return false;
  auto named = http::identity(hub);
  if (!named) {
    next_identity = ticks.now_ms() + kRetryMs;
    if (named.error().error == http::WorkError::unavailable) {
      hub_answered(false, named.error().message);
    } else if (refused != named.error().message) {
      refused = named.error().message;
      std::fprintf(stderr, "%s: %s\n", options.body.c_str(), refused.c_str());
    }
    return false;
  }
  hub_answered(true, "");
  // The time now less the ticks so far is the clock's epoch. Without a
  // clock of its own the body takes the time the hub's answer gave: right
  // to the second, which is how the hub dates its answers.
  auto hub_time = connections->hub_time_ms();
  auto time = options.real_time || !hub_time ? wall_ms() : *hub_time;
  clock.emplace(ticks, time - static_cast<std::int64_t>(ticks.now_ms()));
  executor = std::make_unique<Executor>(ExecutorOptions{*named, log, lease, inbox, &tools, directors, *clock, ids,
                                                        ticks, options.lease_ttl_ms});
  std::fprintf(stderr, "%s: working as %s\n", options.body.c_str(), named->c_str());
  return true;
}

void Link::State::claim() {
  auto at = ticks.now_ms();
  auto every = reached.value_or(false) ? options.poll_ms : kRetryMs;
  if (at - last_claim < every || running.size() >= options.max_runs) return;
  last_claim = at;
  // Never held: the link's thread also moves the runs it holds.
  auto offered = http::claim(hub, options.max_runs - running.size(), directors.refs(), kBodyHash, kFormat, 0);
  if (!offered) {
    if (offered.error().error == http::WorkError::unavailable) {
      hub_answered(false, offered.error().message);
    } else {
      std::fprintf(stderr, "%s: %s\n", options.body.c_str(), offered.error().message.c_str());
    }
    return;
  }
  hub_answered(true, "");
  for (const auto& run_id : *offered) {
    if (auto handle = executor->run(run_id)) running.emplace_back(run_id, *handle);
  }
}

// Hands the mind what the person said once its put is answered.
void Link::State::heard() {
  std::optional<Put> answered;
  {
    std::lock_guard guard(lock);
    answered.swap(put);
  }
  if (!answered) return;
  auto& put = answered->answer;
  if (!put || put->status != 201) {
    std::fprintf(stderr, "%s: the recording was not put: %s\n", options.body.c_str(),
                 put ? put->body.c_str() : put.error().message.c_str());
    to_ui([this] { speaker.chime(Moment::trouble); });
    return;
  }
  auto descriptor = json::parse_shared(std::move(put->body));
  auto blob = descriptor ? descriptor->value().find_string("blob") : std::nullopt;
  auto size = descriptor ? descriptor->value().find("size") : std::nullopt;
  auto bytes = size ? json::safe_integer(*size) : std::nullopt;
  if (!blob || !bytes) return;
  std::printf("heard %s %lld held %zu\n", std::string(*blob).c_str(), static_cast<long long>(*bytes), answered->peak);
  std::fflush(stdout);
  auto id = input_id("heard");
  std::string body;
  json::Writer w(body);
  w.begin_object().key("kind").string("input.message").key("data").begin_object().key("inputId").string(id);
  w.key("message").begin_object().key("attachments").begin_array().begin_object().key("name").string("speech.wav");
  w.key("blob").string(*blob).key("mediaType").string("audio/wav").key("size").integer(*bytes);
  w.end_object().end_array().end_object().end_object().end_object();
  post("/runs/" + options.mind_run + "/inputs", body);
}

void Link::State::step() {
  heard();
  if (wake_owed && signal("body.awake", "awake")) wake_owed = false;
  if (!connect()) return;
  claim();
  executor->pump();
  std::erase_if(running, [this](const auto& r) {
    if (!r.second.done()) return false;
    std::fprintf(stderr, "%s: %s %s\n", options.body.c_str(), r.first.c_str(),
                 std::string(to_string(r.second.result().status)).c_str());
    return true;
  });
  if (owed) {
    bool ended = std::none_of(running.begin(), running.end(), [this](const auto& r) { return r.first == owed->run_id; });
    if (ended || ticks.now_ms() - owed->since >= kAnswerWithinMs) {
      post(owed->route, owed->body);
      owed.reset();
    }
  }
}

void Link::State::serve() {
  while (true) {
    std::vector<Job> jobs;
    {
      std::unique_lock guard(lock);
      woken.wait_for(guard, kStepMs, [this] { return stopping || !for_link.empty(); });
      if (stopping) break;
      jobs.swap(for_link);
    }
    for (auto& job : jobs) job();
    step();
  }
  if (executor) executor->stop();
}

Link::Link(LinkOptions options, std::shared_ptr<http::Connections> connections, Ui& ui, Speaker& speaker)
    : state_(std::make_unique<State>(std::move(options), std::move(connections), ui, speaker)) {
  speaker.read_from(state_->hub);
  state_->thread = std::thread([s = state_.get()] { s->serve(); });
}

Link::~Link() {
  auto& s = *state_;
  {
    std::lock_guard guard(s.lock);
    s.stopping = true;
  }
  s.woken.notify_one();
  s.thread.join();
  if (s.hearing) s.hearing->abandon();
  if (s.putting.joinable()) s.putting.join();
}

void Link::tick(std::uint32_t now) {
  auto& s = *state_;
  s.now = now;
  std::vector<Job> jobs;
  {
    std::lock_guard guard(s.lock);
    jobs.swap(s.for_ui);
  }
  for (auto& job : jobs) job();
  s.settle();
}

void Link::wake() {
  state_->to_link([s = state_.get()] {
    auto now = s->ticks.now_ms();
    if (s->last_wake && now - *s->last_wake < kWakeEveryMs) return;
    s->last_wake = now;
    s->wake_owed = true;
  });
}

void Link::shake() {
  state_->to_link([s = state_.get()] { s->signal("body.shake", "shake"); });
}

void Link::answer(const std::string& run_id, const std::string& gate_id, bool approved) {
  std::string body;
  json::Writer(body)
      .begin_object()
      .key("decision")
      .string(approved ? "approved" : "denied")
      .key("reason")
      .string(std::string(approved ? "allowed" : "denied") + " on " + state_->options.body)
      .end_object();
  auto& s = *state_;
  auto asked = std::exchange(s.asking, std::nullopt);
  s.to_link([&s, asked, route = "/runs/" + run_id + "/gates/" + gate_id + "/answer", body = std::move(body)] {
    if (!asked) {
      s.post(route, body);
      return;
    }
    s.tools.answer(asked->id, kDone);
    s.owed = State::Owed{asked->run_id, route, body, s.ticks.now_ms()};
  });
}

Net Link::net() const { return state_->net.load(); }

void Link::tell(const std::string& text) {
  state_->to_link([s = state_.get(), text] {
    auto id = s->input_id("said");
    std::string body;
    json::Writer w(body);
    w.begin_object().key("kind").string("input.message").key("data").begin_object().key("inputId").string(id);
    w.key("message").begin_object().key("content").string(text).end_object().end_object().end_object();
    s->post("/runs/" + s->options.mind_run + "/inputs", body);
  });
}

void Link::hear(std::shared_ptr<Utterance> said) {
  auto& s = *state_;
  if (s.putting.joinable()) s.putting.join();
  s.hearing = said;
  // A held call: it keeps one of the two connections while the person
  // speaks, and the link's calls and the speaker share the other.
  s.putting = std::thread([&s, said, person = s.person] {
    std::vector<std::uint8_t> piece;
    auto put = person.send_chunked("PUT", "/runs/" + s.options.mind_run + "/blobs", "audio/wav",
                                   [&]() -> std::optional<std::span<const char>> {
                                     auto next = said->take();
                                     if (!next) return std::nullopt;
                                     piece = std::move(*next);
                                     return std::span<const char>(reinterpret_cast<const char*>(piece.data()),
                                                                  piece.size());
                                   });
    {
      std::lock_guard guard(s.lock);
      s.put.emplace(State::Put{std::move(put), said->peak()});
    }
    s.woken.notify_one();
  });
}

}  // namespace pip
