#include "corbits/testee/durable.hpp"

#include <algorithm>
#include <iterator>
#include <map>
#include <optional>

#include "corbits/clock.hpp"
#include "corbits/durable.hpp"
#include "corbits/refs.hpp"
#include "corbits/transition.hpp"
#include "corbits/values.hpp"

namespace corbits::testee {
namespace {

using durable::Context;
using durable::Flow;
using durable::Value;

std::string text(json::Value v, std::string_view key) {
  return std::string(v.find_string(key).value_or(""));
}
// A row may give a number no integer holds, to have it refused. The library
// takes only integers, so its place is taken by one that is refused as well.
std::int64_t integer(json::Value v, std::string_view key) {
  return json::safe_integer(*v.find(key)).value_or(-1);
}

// --- the interpreter ---

using Vars = std::map<std::string, Value, std::less<>>;
// What a block returned, or none when it ran to its end.
using Returned = std::optional<Value>;

Value member(const Value& of, std::string_view key) {
  auto m = of.value().find(key);
  return m ? of.at(*m) : Value{};
}

// The value a selector picks out of the variables, null where it leads nowhere.
Value select(const Value& selector, const Vars& vars) {
  if (selector.empty()) return json::null();
  if (auto literal = member(selector, "literal"); !literal.empty()) return literal;
  if (auto object = member(selector, "object"); !object.empty()) {
    std::vector<json::Entry> members;
    for (auto m : object.value().members()) members.emplace_back(m.key, select(object.at(m.value), vars));
    return json::object(members);
  }
  auto path = selector.value().find_string("from").value_or("");
  auto next = [&] {
    auto dot = path.find('.');
    auto key = path.substr(0, dot);
    path = dot == std::string_view::npos ? std::string_view{} : path.substr(dot + 1);
    return key;
  };
  auto var = vars.find(next());
  if (var == vars.end()) return json::null();
  auto at = var->second;
  while (!path.empty()) {
    auto key = next();
    if (at = member(at, key); at.empty()) return json::null();
  }
  return at;
}

bool holds(const Value& condition, const Vars& vars) {
  std::vector<Value> sides;
  for (auto side : condition.value().find("equals")->items()) sides.push_back(select(condition.at(side), vars));
  return json::equal(sides.at(0).value(), sides.at(1).value());
}

std::string as_text(const Value& v) {
  return v.value().is_string() ? std::string(v.value().string()) : json::to_string(v.value());
}

durable::Retry retry_of(json::Value v) {
  durable::Retry retry{integer(v, "attempts"), integer(v, "backoffMs")};
  if (v.find("maxBackoffMs")) retry.max_backoff_ms = integer(v, "maxBackoffMs");
  auto codes = [&](std::string_view key, std::vector<std::string>& into) {
    if (auto list = v.find(key)) {
      for (auto code : list->items()) into.emplace_back(code.string());
    }
  };
  codes("only", retry.only);
  codes("unless", retry.unless);
  return retry;
}

std::optional<std::string> optional_text(json::Value v, std::string_view key) {
  auto held = v.find_string(key);
  return held ? std::optional<std::string>(*held) : std::nullopt;
}

// The keys a step asks by, `undo` aside, which stands beside them too.
constexpr std::string_view kAsks[] = {"call",    "op",    "child", "prompt", "gate", "signal",
                                      "message", "input", "sleep", "until",  "now"};

// Whether an undo is one the library's `Undo` can hold: it is typed, so a row
// that asks for another kind, or for keys no undo has, is refused here in the
// library's place.
bool can_be_undo(json::Value undo) {
  auto asks = std::count_if(std::begin(kAsks), std::end(kAsks), [&](auto key) { return undo.find(key).has_value(); });
  auto name = undo.find("outputAs");
  return asks == 1 && (undo.find("call") || undo.find("op") || undo.find("child")) && !undo.find("undo") &&
         !undo.find("n") && (!name || name->is_string());
}

durable::Undo undo_of(const Value& ask, const Vars& vars) {
  auto undo = [&] {
    auto with = [&](const Value& what) { return select(member(what, "with"), vars); };
    if (auto call = member(ask, "call"); !call.empty()) {
      return durable::Undo::call(text(call.value(), "tool"), with(call));
    }
    if (auto op = member(ask, "op"); !op.empty()) {
      return durable::Undo::op(text(op.value(), "module"), text(op.value(), "op"), with(op));
    }
    auto child = member(ask, "child");
    return durable::Undo::child(text(child.value(), "director"), with(child), optional_text(child.value(), "hash"));
  }();
  if (auto retry = ask.value().find("retry")) undo = std::move(undo).retry(retry_of(*retry));
  if (ask.value().find("timeoutMs")) undo = std::move(undo).timeout_ms(integer(ask.value(), "timeoutMs"));
  if (auto key = ask.value().find_string("outputAs")) undo = std::move(undo).output_as(std::string(*key));
  return undo;
}

// Whether the step asks for the undo of another, and does not name its own.
bool is_undo(const Value& ask) {
  auto undo = ask.value().find("undo");
  return undo && undo->find("step") &&
         std::none_of(std::begin(kAsks), std::end(kAsks), [&](auto key) { return ask.value().find(key).has_value(); });
}

// Whether the library's types can hold the step at all. One they cannot is
// refused as the library refuses, before it is asked for.
bool can_be_asked(const Value& ask, const Vars& vars) {
  constexpr int kDeepest = 32;
  auto undo = ask.value().find("undo");
  if (undo && !is_undo(ask) && !can_be_undo(*undo)) return false;
  // `prompt` takes a text, which no longer says how deep its value was.
  auto prompt = member(ask, "prompt");
  return prompt.empty() || json::depth(select(member(prompt, "about"), vars).value()) <= kDeepest;
}

durable::Step asked(Context& run, const Value& ask, const Vars& vars) {
  auto selected = [&](const Value& of, std::string_view key) { return select(member(of, key), vars); };
  if (auto a = member(ask, "call"); !a.empty()) return run.call(text(a.value(), "tool"), selected(a, "with"));
  if (auto a = member(ask, "op"); !a.empty()) {
    return run.op(text(a.value(), "module"), text(a.value(), "op"), selected(a, "with"));
  }
  if (auto a = member(ask, "child"); !a.empty()) {
    return run.child(text(a.value(), "director"), selected(a, "with"), optional_text(a.value(), "hash"));
  }
  if (auto a = member(ask, "prompt"); !a.empty()) {
    auto source = *a.value().find("source");
    return run.prompt({text(source, "sourceId"), optional_text(source, "model")}, text(a.value(), "instructions"),
                      as_text(selected(a, "about")));
  }
  if (auto a = member(ask, "gate"); !a.empty()) {
    auto type = text(a.value(), "type") == "approval" ? durable::GateType::approval : durable::GateType::answer;
    return run.gate(type, a.value().find("request") ? std::optional(selected(a, "request")) : std::nullopt);
  }
  if (auto a = member(ask, "signal"); !a.empty()) {
    return run.signal(text(a.value(), "name"), optional_text(a.value(), "of"));
  }
  if (!member(ask, "message").empty()) return run.message();
  if (auto a = member(ask, "input"); !a.empty()) return run.input(text(a.value(), "kind"));
  if (is_undo(ask)) return run.undo(text(member(ask, "undo").value(), "step"));
  if (auto a = member(ask, "sleep"); !a.empty()) return run.sleep(integer(a.value(), "ms"));
  if (auto a = member(ask, "until"); !a.empty()) return run.until(as_text(selected(a, "at")));
  return run.now();
}

durable::Step step_of(Context& run, const Value& ask, const Vars& vars) {
  auto step = asked(run, ask, vars);
  auto v = ask.value();
  if (auto name = member(ask, "name"); !name.empty()) {
    step = std::move(step).named(as_text(name.value().is_string() ? name : select(name, vars)));
  }
  if (auto retry = v.find("retry")) step = std::move(step).retry(retry_of(*retry));
  if (v.find("timeoutMs")) step = std::move(step).timeout_ms(integer(v, "timeoutMs"));
  // A row says all it means, and has none of the library's own defaults.
  auto idempotent = v.find("idempotent");
  step = std::move(step).idempotent(idempotent && idempotent->boolean());
  if (auto undo = member(ask, "undo"); !undo.empty() && !is_undo(ask)) step = std::move(step).undo(undo_of(undo, vars));
  return step;
}

Flow<Returned> block(Context& run, Value statements, Vars& vars);

// A block that runs however the code before it ends: by its owner's hand, or
// when that code's branch is let go.
class Finally {
 public:
  Finally(Context& run, Value code, Vars& vars) : run_(run), code_(std::move(code)), vars_(vars) {}
  Finally(const Finally&) = delete;
  Finally& operator=(const Finally&) = delete;
  ~Finally() {
    if (!code_.empty()) run_.clean_up(block(run_, code_, vars_));
  }
  [[nodiscard]] Value take() { return std::exchange(code_, {}); }

 private:
  Context& run_;
  Value code_;
  Vars& vars_;
};

Flow<Returned> tried(Context& run, Value statement, Vars& vars) {
  Finally last(run, member(statement, "finally"), vars);
  auto result = co_await caught(block(run, member(statement, "try"), vars));
  if (auto handler = member(statement, "catch"); !result && !handler.empty()) {
    const auto& error = result.error();
    if (auto as = statement.value().find_string("as")) {
      vars.insert_or_assign(std::string(*as), json::object({{"code", json::text(error.code.value_or("threw"))},
                                                            {"message", json::text(error.message)}}));
    }
    result = co_await caught(block(run, handler, vars));
  }
  if (auto code = last.take(); !code.empty()) {
    if (auto returned = co_await block(run, code, vars)) co_return returned;
  }
  co_return result;
}

// A branch has variables of its own, and gives what it returns, else null.
Flow<Value> branch(Context& run, Value statements, Vars vars) {
  auto returned = co_await block(run, std::move(statements), vars);
  co_return returned ? *returned : json::null();
}

Flow<Returned> block(Context& run, Value statements, Vars& vars) {
  for (auto item : statements.value().items()) {
    auto statement = statements.at(item);
    Value given;
    if (auto ask = member(statement, "await"); !ask.empty()) {
      if (!can_be_asked(ask, vars)) co_return Err{failure("threw", "a step no log could hold")};
      given = co_await step_of(run, ask, vars);
    } else if (!member(statement, "try").empty()) {
      if (auto returned = co_await tried(run, statement, vars)) co_return returned;
      continue;  // `as` names the error, not a value
    } else if (auto all = member(statement, "all"); !all.empty()) {
      std::vector<Flow<Value>> branches;
      for (auto code : all.value().items()) branches.push_back(branch(run, all.at(code), vars));
      auto most = item.find("most") ? static_cast<std::size_t>(integer(item, "most")) : durable::kNoLimit;
      given = json::array(co_await run.all(std::move(branches), most));
    } else if (auto each = member(statement, "each"); !each.empty()) {
      auto list = select(each, vars);
      if (!list.value().is_array()) co_return Err{Failure{.message = "each takes a list"}};
      std::vector<Flow<Value>> branches;
      for (auto one : list.value().items()) {
        auto own = vars;
        own.insert_or_assign(text(item, "item"), list.at(one));
        branches.push_back(branch(run, member(statement, "do"), std::move(own)));
      }
      auto most = item.find("most") ? static_cast<std::size_t>(integer(item, "most")) : durable::kNoLimit;
      given = json::array(co_await run.all(std::move(branches), most));
    } else if (auto race = member(statement, "race"); !race.empty()) {
      std::vector<durable::Racer<Value>> racers;
      for (auto r : race.value().items()) {
        racers.push_back(durable::racer(text(r, "name"), branch(run, race.at(*r.find("do")), vars)));
      }
      auto won = co_await run.race(std::move(racers));
      given = json::object({{"winner", json::text(won.winner)}, {"value", won.value}});
    } else if (auto repeat = member(statement, "repeat"); !repeat.empty()) {
      do {
        if (auto returned = co_await block(run, repeat, vars)) co_return returned;
      } while (!holds(member(statement, "until"), vars));
    } else if (auto condition = member(statement, "if"); !condition.empty()) {
      auto code = member(statement, holds(condition, vars) ? "then" : "else");
      if (!code.empty()) {
        if (auto returned = co_await block(run, code, vars)) co_return returned;
      }
    } else if (auto name = item.find_string("set")) {
      vars.insert_or_assign(std::string(*name), select(member(statement, "to"), vars));
    } else if (auto selector = member(statement, "return"); !selector.empty()) {
      co_return Returned(select(selector, vars));
    } else if (auto fail = item.find("fail")) {
      co_return Err{failure(text(*fail, "code"), text(*fail, "message"))};
    }
    if (auto as = item.find_string("as"); as && !given.empty()) vars.insert_or_assign(std::string(*as), given);
  }
  co_return Returned();
}

Flow<Value> interpret(Context& run, Value input, Value program) {
  Vars vars;
  vars.emplace("input", std::move(input));
  auto returned = co_await block(run, std::move(program), vars);
  co_return returned ? *returned : json::null();
}

// --- the run of a row ---

template <class Write>
std::string written(Write write) {
  std::string out;
  json::Writer w(out);
  write(w);
  return out;
}

// A step.started's data, its record a ref that names nothing.
std::string with_no_record(json::Value data) {
  return written([&](json::Writer& w) {
    w.begin_object();
    for (auto m : data.members()) w.key(m.key).value(m.value);
    w.key("input").begin_object().key("ref").string("").end_object().end_object();
  });
}

// A log whose envelopes are filled in. An event that is decided here is
// judged: it has to be one that may follow. A log a row gives is taken as it
// is, since it may leave out what a reader does not need.
class RunLog {
 public:
  RunLog(std::int64_t clock_ms, std::vector<const Module*> modules)
      : clock_ms_(clock_ms), modules_(std::move(modules)) {}

  // Reads a module's events from here on.
  void hold(const Module* module) { modules_.push_back(module); }

  // Takes an event of a row's log, `{ kind, data, causationId, blobs }`. A row
  // may name a cause of an input too, which has none: it is left out.
  std::optional<std::string> take(json::Value given) {
    auto kind = text(given, "kind");
    auto cause = kind.starts_with("input.") ? std::nullopt : given.find_string("causationId");
    auto blobs = given.find("blobs");
    auto blobs_json = blobs ? std::optional(json::to_string(*blobs)) : std::nullopt;
    auto data = *given.find("data");
    // An event that lacks its record is refused by parse_event, so no log here
    // can hold one. A ref that reads as no record stands in its place.
    bool lacks = kind == "step.started" && !data.find("input");
    auto event = made(kind, lacks ? with_no_record(data) : json::to_string(data), cause, blobs_json);
    if (!event) return event.error();
    return fold(*event);
  }

  // The event as the log has it, or why it cannot.
  Result<Event, std::string> append(std::string_view kind, std::string_view data,
                                    std::optional<std::string_view> cause) {
    auto event = made(kind, data, cause);
    if (!event) return event;
    if (auto refusal = validate_transition(state_, *event)) return Err{at(*event) + refusal->message};
    if (auto why = fold(*event)) return Err{std::move(*why)};
    return event;
  }

  // An input, or the record that it was refused where it may not follow.
  Result<Event, std::string> append_input(std::string_view kind, json::Value data) {
    auto event = made(kind, json::to_string(data), std::nullopt);
    if (!event) return event;
    auto refusal = validate_transition(state_, *event);
    if (!refusal) return append(kind, json::to_string(data), std::nullopt);
    return append("input.refused", written([&](json::Writer& w) {
                    w.begin_object().key("inputId").string(text(data, "inputId")).key("kind").string(kind);
                    w.key("code").string("invalid-transition");
                    if (refusal->rule) w.key("rule").string(*refusal->rule);
                    w.key("message").string(refusal->message).end_object();
                  }),
                  std::nullopt);
  }

  [[nodiscard]] const RunState& state() const { return state_; }
  [[nodiscard]] const std::vector<Event>& events() const { return events_; }

 private:
  static std::string at(const Event& event) {
    return std::string(event.kind()) + " at seq " + std::to_string(event.seq()) + ": ";
  }
  Result<Event, std::string> made(std::string_view kind, std::string_view data, std::optional<std::string_view> cause,
                                  std::optional<std::string_view> blobs = std::nullopt) const {
    auto seq = state_.head + 1;
    auto id = "e" + std::to_string(seq);
    auto time = iso_time(clock_ms_ + seq * 1000);
    auto event = make_event({"run-1", seq, id, time, cause, {"row", 1}, blobs}, kind, data);
    if (event) return std::move(*event);
    return Err{std::string(kind) + " at seq " + std::to_string(seq) + ": " + joined(event.error().issues)};
  }
  std::optional<std::string> fold(const Event& event) {
    if (auto why = reduce_with(state_, modules_, event)) return at(event) + *why;
    events_.push_back(event);
    return std::nullopt;
  }

  std::int64_t clock_ms_;
  std::vector<const Module*> modules_;
  RunState state_;
  std::vector<Event> events_;
};

constexpr std::string_view kDirector = "durable-row";

// A director that is there to be named: no row runs one.
class Named final : public Director {
 public:
  explicit Named(std::string ref) : ref_(std::move(ref)) {}
  [[nodiscard]] std::string_view ref() const override { return ref_; }
  [[nodiscard]] std::string_view hash() const override { return "h"; }
  Decision decide(const RunState&, const Cause&) override { return Thrown{"no row runs it"}; }

 private:
  std::string ref_;
};

class Driven {
 public:
  explicit Driven(std::int64_t clock_ms) : log_(clock_ms, {&durable::module()}) {}

  // Puts a program in the function's place, with the modules and directors it
  // carries, or else those of `given`; the next cause records it.
  std::optional<std::string> deploy(std::string hash, const Value& code, const Value& given) {
    auto carries = [&](std::string_view key) {
      auto own = code.value().find(key);
      return own ? own : given.value().find(key);
    };
    std::vector<const Module*> carried;
    if (auto names = carries("modules")) {
      for (auto name : names->items()) {
        auto& held = modules_[std::string(name.string())];
        if (!held) {
          auto module = make_module(name.string());
          if (!module) return module.error();
          held = std::move(*module);
          log_.hold(held.get());
        }
        carried.push_back(held.get());
      }
    }
    std::optional<std::vector<Director*>> children;
    if (auto names = carries("directors")) {
      children.emplace();
      for (auto name : names->items()) {
        children->push_back(directors_.emplace_back(std::make_unique<Named>(std::string(name.string()))).get());
      }
    }
    auto program = member(code, "program");
    auto function = [program = std::move(program)](Context& run, Value input) {
      return interpret(run, std::move(input), program);
    };
    director_ = std::make_unique<durable::DurableDirector>(durable::DirectorOptions{
        std::string(kDirector), std::move(hash), std::move(function), std::move(carried), std::move(children)});
    return std::nullopt;
  }

  // Goes on from a log another run wrote.
  std::optional<std::string> resume(json::Value given) {
    for (auto event : given.items()) {
      if (auto why = log_.take(event)) return why;
    }
    return std::nullopt;
  }

  std::optional<std::string> start(json::Value payload) {
    auto started = log_.append("run.started", written([&](json::Writer& w) {
                                 w.begin_object().key("directorRef").string(kDirector).key("trigger").begin_object();
                                 w.key("type").string("manual").key("payload").value(payload);
                                 w.end_object().end_object();
                               }),
                               std::nullopt);
    if (!started) return started.error();
    return decide(Started{std::string(started->at())}, std::string(started->id()));
  }

  std::optional<std::string> feed(json::Value item) {
    if (auto input = item.find("input")) {
      auto data = *input->find("data");
      auto kind = text(*input, "kind");
      if (log_.state().input_ids.contains(text(data, "inputId"))) return std::nullopt;
      auto event = log_.append_input(kind, data);
      if (!event) return event.error();
      if (event->is(Kernel::input_refused)) return std::nullopt;
      auto why = decide(InputCause{*event}, std::string(event->id()));
      if (why || !event->is(Kernel::input_cancel)) return why;
      return kept(log_.append("run.cancelled", "{}", event->id()));
    }
    auto outcome = *item.find("outcome");
    const auto* asked = log_.state().in_flight_intent(text(outcome, "intentId"));
    if (asked == nullptr) return "no intent " + text(outcome, "intentId") + " in flight";
    auto intent = *asked;
    auto event = log_.append("outcome" + std::string(intent.kind()).substr(6), written([&](json::Writer& w) {
                               w.begin_object().key("intentId").string(text(outcome, "intentId"));
                               w.key("result").value(*outcome.find("result")).end_object();
                             }),
                             intent.id());
    if (!event) return event.error();
    return decide(OutcomeCause{*event, intent}, std::string(event->id()));
  }

  [[nodiscard]] const RunLog& log() const { return log_; }

 private:
  static std::optional<std::string> kept(const Result<Event, std::string>& appended) {
    return appended ? std::nullopt : std::optional(appended.error());
  }

  std::optional<std::string> decide(const Cause& cause, const std::string& cause_id) {
    if (log_.state().ended()) return std::nullopt;
    if (log_.state().status.director_hash != director_->hash()) {
      auto resolved = written([&](json::Writer& w) {
        w.begin_object().key("directorRef").string(kDirector).key("directorHash").string(director_->hash());
        w.key("modules").begin_array();
        for (const auto* m : director_->modules()) {
          w.begin_object().key("name").string(m->spec().name).key("version").integer(m->spec().version).end_object();
        }
        w.end_array().end_object();
      });
      if (auto why = kept(log_.append("director.resolved", resolved, cause_id))) return why;
    }
    auto decision = director_->decide(log_.state(), cause);
    if (const auto* threw = std::get_if<Thrown>(&decision)) return "the director threw: " + threw->message;
    const auto& commands = std::get<std::vector<Command>>(decision);
    // Judged event by event: the engine has judged an op's arguments itself.
    for (const auto& command : commands) {
      if (auto why = stage(command, cause_id)) return why;
    }
    return std::nullopt;
  }

  // The event a command asks for: an intent names no cause.
  std::optional<std::string> stage(const Command& command, const std::string& cause_id) {
    auto intent = [&](const std::string& kind, const std::string& id, const std::optional<std::string>& key,
                      const Value& input) {
      return kept(log_.append(kind, written([&](json::Writer& w) {
                                w.begin_object().key("intentId").string(id);
                                if (key) w.key("key").string(*key);
                                w.key("input").value(input.value()).end_object();
                              }),
                              std::nullopt));
    };
    auto event = [&](const std::string& kind, std::string_view key, const Value& held) {
      return kept(log_.append(
          kind, written([&](json::Writer& w) { w.begin_object().key(key).value(held.value()).end_object(); }),
          cause_id));
    };
    if (const auto* a = std::get_if<Append>(&command)) {
      return kept(log_.append(a->kind, json::to_string(a->data.value()), cause_id));
    }
    if (const auto* i = std::get_if<Issue>(&command)) {
      return intent("intent." + i->port + "." + i->op, i->intent_id.value_or(""), std::nullopt, i->input);
    }
    if (const auto* m = std::get_if<ModuleCommand>(&command)) {
      if (m->kind.starts_with("intent.")) return intent(m->kind, m->intent_id.value_or(""), m->key, m->data);
      return event(m->kind, "data", m->data);
    }
    if (const auto* c = std::get_if<Complete>(&command)) return event("run.completed", "output", c->output);
    return event("run.failed", "error", std::get<Fail>(command).error);
  }

  std::map<std::string, std::unique_ptr<Module>, std::less<>> modules_;  // that any code carried
  std::vector<std::unique_ptr<Named>> directors_;
  RunLog log_;
  std::unique_ptr<durable::DurableDirector> director_;
};

// --- what a row shows ---

// A value with each inline `json:` ref opened, so no order of keys matters.
void write_opened(json::Writer& w, json::Value v) {
  if (v.is_array()) {
    w.begin_array();
    for (auto item : v.items()) write_opened(w, item);
    w.end_array();
    return;
  }
  if (!v.is_object()) {
    w.value(v);
    return;
  }
  auto ref = v.size() == 1 ? v.find_string("ref") : std::nullopt;
  w.begin_object();
  if (auto held = ref && ref->starts_with("json:") ? read_ref(*ref) : std::nullopt) {
    w.key("json").value(held->value());
  } else {
    for (auto m : v.members()) write_opened(w.key(m.key), m.value);
  }
  w.end_object();
}

void write_reading(json::Writer& w, const Result<durable::Reading, Failure>& read) {
  w.begin_object();
  if (!read && read.error().code == "unread") {
    w.key("unread").boolean(true).end_object();
    return;
  }
  if (!read) {
    w.key("refused").begin_object().key("code").string(read.error().code.value_or("")).end_object().end_object();
    return;
  }
  auto list = [&](std::string_view key, const std::vector<std::string>& steps) {
    w.key(key).begin_array();
    for (const auto& s : steps) w.string(s);
    w.end_array();
  };
  w.key("phase").string(durable::to_string(read->phase));
  if (read->problem) {
    w.key("problem").begin_object().key("why").string(read->problem->why);
    if (read->problem->step) w.key("step").string(*read->problem->step);
    w.end_object();
  }
  if (!read->error.empty()) w.key("error").value(read->error.value());
  list("waiting", read->waiting);
  list("owed", read->owed);
  list("unanswered", read->unanswered);
  list("unread", read->unread);
  list("doubted", read->doubted);
  w.end_object();
}

}  // namespace

Shown durable_run(const json::Shared& given) {
  auto v = given.value();
  auto clock = instant_ms(text(v, "clock"));
  if (!clock) return Err{std::string("a clock that is no IsoTime")};
  Driven run(*clock);
  if (auto why = run.deploy("h1", given, given)) return Err{std::move(*why)};
  auto log = v.find("log");
  if (auto why = log ? run.resume(*log) : run.start(*v.find("payload"))) return Err{std::move(*why)};
  // The director's first event and the run's own are every row's alike.
  auto shown = log ? static_cast<std::int64_t>(log->size()) + 1 : 3;
  for (auto item : v.find("feed")->items()) {
    if (auto deploy = item.find("deploy")) {
      if (auto why = run.deploy(text(*deploy, "hash"), given.at(*deploy), given)) return Err{std::move(*why)};
    } else if (auto why = run.feed(item)) {
      return Err{std::move(*why)};
    }
  }
  return written([&](json::Writer& w) {
    w.begin_object().key("log").begin_array();
    for (const auto& e : run.log().events()) {
      if (e.seq() < shown) continue;
      w.begin_object().key("kind").string(e.kind()).key("data");
      write_opened(w, e.data());
      if (auto cause = e.causation_id()) w.key("causationId").string(*cause);
      w.end_object();
    }
    w.end_array().key("read");
    write_reading(w, durable::read(run.log().events()));
    w.end_object();
  });
}

Shown durable_read(const json::Shared& given) {
  auto v = given.value();
  auto clock = instant_ms(text(v, "clock"));
  if (!clock) return Err{std::string("a clock that is no IsoTime")};
  RunLog log(*clock, {&durable::module()});
  for (auto e : v.find("log")->items()) {
    if (auto why = log.take(e)) return Err{std::move(*why)};
  }
  return written([&](json::Writer& w) { write_reading(w, durable::read(log.events())); });
}

Shown durable_step_name(const json::Shared& given) {
  return written([&](json::Writer& w) {
    w.begin_object().key("id").string(durable::step_id(text(given.value(), "name"))).end_object();
  });
}

}  // namespace corbits::testee
