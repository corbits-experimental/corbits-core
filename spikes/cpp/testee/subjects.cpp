#include "corbits/testee/subjects.hpp"

#include <algorithm>
#include <map>
#include <memory>

#include "corbits/blobs.hpp"
#include "corbits/director.hpp"
#include "corbits/hydrate.hpp"
#include "corbits/memory.hpp"
#include "corbits/names.hpp"
#include "corbits/pointer.hpp"
#include "corbits/refs.hpp"
#include "corbits/sha256.hpp"
#include "corbits/transition.hpp"
#include "corbits/transport.hpp"

namespace corbits::testee {
namespace {

using Given = const json::Shared&;
constexpr std::string_view kAccepted = R"("accepted")";

template <class Write>
std::string written(Write write) {
  std::string out;
  json::Writer w(out);
  write(w);
  return out;
}

std::string refused(std::string_view code) {
  return written([&](json::Writer& w) {
    w.begin_object().key("refused").begin_object().key("code").string(code).end_object().end_object();
  });
}

std::string text(json::Value v, std::string_view key) {
  return std::string(v.find_string(key).value_or(""));
}
std::optional<std::int64_t> integer(json::Value v, std::string_view key) {
  auto held = v.find(key);
  return held ? json::safe_integer(*held) : std::nullopt;
}
Err<std::string> threw(std::string why) {
  return Err{std::move(why)};
}

void write_failure(json::Writer& w, const Failure& f) {
  w.begin_object();
  if (f.code) w.key("code").string(*f.code);
  w.key("message").string(f.message).end_object();
}

// The state of a run a row gives; an empty one's when it gives none.
Result<RunState, std::string> state_of(Given given, std::optional<json::Value> run) {
  RunState state;
  if (!run || !run->is_object()) return state;
  auto events = run_events(given.at(*run));
  if (!events) return Err{std::move(events).error()};
  for (const auto& e : *events) reduce(state, e);
  return state;
}

// --- events and runs ---

Shown event_parse(Given given) {
  auto e = parse_event(given);
  if (e) return std::string(kAccepted);
  switch (e.error().refusal) {
    case Refusal::format: return refused("unsupported-format");
    case Refusal::kind: return refused("unknown-kind");
    case Refusal::shape: break;
  }
  return refused("shape");
}

Shown event_issues(Given given) {
  auto e = parse_event(given);
  return written([&](json::Writer& w) {
    w.begin_array();
    if (!e) {
      for (const auto& issue : e.error().issues) w.string(issue);
    }
    w.end_array();
  });
}

Shown event_kind(Given given) {
  auto kind = text(given.value(), "kind");
  auto of = classify_kind(kind);
  constexpr std::string_view kClasses[] = {"decision", "intent", "outcome", "input"};
  return written([&](json::Writer& w) {
    w.begin_object();
    if (const auto* const* kernel = std::get_if<const KernelKind*>(&of)) {
      w.key("type").string("kernel").key("class").string(kClasses[static_cast<std::size_t>((*kernel)->cls)]);
    } else if (const auto* m = std::get_if<ModuleKind>(&of)) {
      w.key("type").string("module").key("class").string(kClasses[static_cast<std::size_t>(m->cls)]);
      w.key("module").string(m->module).key("name").string(m->name);
    } else {
      w.key("type").string("unknown");
    }
    w.end_object();
  });
}

Shown run_transition(Given given) {
  auto events = run_events(given);
  if (!events) return threw(events.error());
  if (events->empty()) return threw("a transition row with no events");
  RunState state;
  for (std::size_t i = 0; i < events->size(); ++i) {
    const auto& e = (*events)[i];
    if (auto refusal = validate_transition(state, e)) {
      if (i + 1 == events->size()) return refused(refusal->code.value_or(""));
      return threw("event " + std::to_string(e.seq()) + " is refused: " + refusal->message);
    }
    reduce(state, e);
  }
  return to_json(state);
}

Shown run_replay(Given given) {
  auto events = run_events(given);
  if (!events) return threw(events.error());
  RunState state;
  return written([&](json::Writer& w) {
    w.begin_array();
    for (const auto& e : *events) {
      bool legal = !validate_transition(state, e);
      reduce(state, e);
      w.begin_object().key("seq").integer(e.seq()).key("legal").boolean(legal).key("state").raw(to_json(state));
      w.end_object();
    }
    w.end_array();
  });
}

Shown run_fold(Given given) {
  auto state = state_of(given, given.value().find("run"));
  if (!state) return threw(state.error());
  auto whole = to_json(*state);
  auto views = given.value().find("views");
  if (!views) return whole;
  auto parsed = json::parse_shared(whole, kRowDepth);
  return written([&](json::Writer& w) {
    w.begin_object();
    for (auto view : views->items()) {
      auto held = parsed->value().find(view.string());
      w.key(view.string());
      if (held) {
        w.value(*held);
      } else {
        w.null();
      }
    }
    w.end_object();
  });
}

struct Held {
  std::vector<std::unique_ptr<Module>> owned;
  std::vector<const Module*> modules;
};
Result<Held, std::string> held_modules(json::Value given) {
  Held held;
  if (auto names = given.find("modules")) {
    for (auto name : names->items()) {
      auto module = make_module(name.string());
      if (!module) return Err{module.error()};
      held.modules.push_back(module->get());
      held.owned.push_back(std::move(*module));
    }
  }
  return held;
}

std::string unread(const Failure& f) {
  return written([&](json::Writer& w) {
    w.begin_object().key("error");
    write_failure(w, f);
    w.end_object();
  });
}

Shown run_read(Given given) {
  auto events = run_values(given);
  if (!events) return threw(events.error());
  auto read = corbits::read_run(*events, {});
  if (read) return std::string(R"("read")");
  if (read.error().threw) return threw(read.error().failure.message);
  return unread(read.error().failure);
}

void write_absent(json::Writer& w, const std::vector<AbsentValue>& absent) {
  w.begin_array();
  for (const auto& a : absent) {
    w.begin_object();
    if (a.seq) w.key("seq").integer(*a.seq);
    w.key("kind").string(a.kind).key("path").string(a.path).key("blob").string(a.blob).end_object();
  }
  w.end_array();
}

Shown module_read(Given given) {
  const std::string kThrew = R"({"threw":true})";
  auto held = held_modules(given.value());
  if (!held) return threw(held.error());
  auto events = run_values(given.at(*given.value().find("run")));
  if (!events) return threw(events.error());
  auto read = corbits::read_run(*events, held->modules);
  if (!read) return read.error().threw ? kThrew : unread(read.error().failure);
  std::string states;
  json::Writer s(states);
  s.begin_object();
  std::size_t i = 0;
  if (auto names = given.value().find("modules")) {
    for (auto name : names->items()) {
      auto state = held->modules[i++]->of(read->state);
      if (!state) return kThrew;
      s.key(name.string()).value(state->value());
    }
  }
  s.end_object();
  return written([&](json::Writer& w) {
    w.begin_object().key("state").raw(to_json(read->state)).key("modules").raw(states).key("unknown").begin_array();
    for (const auto& u : read->unknown) {
      w.begin_object().key("name").string(u.name).key("version").integer(u.version).end_object();
    }
    w.end_array().key("absent");
    write_absent(w, read->absent);
    w.end_object();
  });
}

Shown value_held(Given given) {
  auto v = given.value();
  auto events = run_events(given.at(*v.find("run")));
  if (!events) return threw(events.error());
  auto through = static_cast<std::size_t>(integer(v, "through").value_or(INT64_MAX));
  std::vector<ValuePosition> values;
  for (auto p : v.find("values")->items()) values.push_back({integer(p, "seq").value_or(0), text(p, "path")});
  auto held = held_values(std::span(*events).first(std::min(through, events->size())), values);
  return written([&](json::Writer& w) {
    w.begin_array();
    for (const auto& p : held) w.begin_object().key("seq").integer(p.seq).key("path").string(p.path).end_object();
    w.end_array();
  });
}

// --- ports ---

Shown port_hydrate(Given given) {
  auto v = given.value();
  auto state = state_of(given, v.find("run"));
  if (!state) return threw(state.error());
  const auto* op = find_op(text(v, "port"), text(v, "op"));
  if (op == nullptr) return threw("no op " + text(v, "port") + "." + text(v, "op"));
  Envelopes envelopes;
  if (auto held = v.find("envelopes"); held && held->is_object()) {
    for (auto m : held->members()) envelopes.emplace(m.key, m.value.string());
  }
  auto input = hydrate(*state, *op, given.at(*v.find("issued")), envelopes);
  if (input) return written([&](json::Writer& w) { w.begin_object().key("input").value(input->value()).end_object(); });
  return written([&](json::Writer& w) {
    const auto& f = input.error();
    w.begin_object().key("refused").begin_object().key("code").string(f.code.value_or("port-error")).end_object();
    w.key("retryable").boolean(f.retryable.value_or(false)).end_object();
  });
}

// An op's output as recorded, and the envelopes it left beside the log.
Result<std::pair<json::Shared, Envelopes>, std::string> redacted(Given given) {
  auto v = given.value();
  const auto* op = find_op(text(v, "port"), text(v, "op"));
  if (op == nullptr) return Err{"no op " + text(v, "port") + "." + text(v, "op")};
  Envelopes envelopes;
  auto output = redact(*op, given.at(*v.find("output")), envelopes);
  return std::pair(std::move(output), std::move(envelopes));
}

Shown port_redact(Given given) {
  auto r = redacted(given);
  if (!r) return threw(r.error());
  return json::to_string(r->first.value());
}

Shown port_transient(Given given) {
  auto r = redacted(given);
  if (!r) return threw(r.error());
  if (r->second.empty()) return std::string("{}");
  return written([&](json::Writer& w) {
    w.begin_object().key("envelopes").begin_array();
    for (const auto& [hash, envelope] : r->second) w.begin_array().string(hash).string(envelope).end_array();
    w.end_array().end_object();
  });
}

Shown port_context_of(Given given) {
  auto state = state_of(given, given.value().find("run"));
  if (!state) return threw(state.error());
  return port_context(*state, text(given.value(), "intentId"));
}

Shown envelope_hash(Given given) {
  return "\"" + sha256_hex(text(given.value(), "envelope")) + "\"";
}

// --- values and blobs ---

Shown blob_named(Given given) {
  auto salt = from_hex(text(given.value(), "salt")), content = from_hex(text(given.value(), "content"));
  if (!salt) return threw(salt.error());
  if (!content) return threw(content.error());
  return written([&](json::Writer& w) {
    w.begin_object().key("blob").string(blob_name(*salt + *content));
    w.key("size").integer(static_cast<std::int64_t>(content->size())).end_object();
  });
}

Shown blob_range(Given given) {
  std::optional<ByteRange> range;
  if (auto r = given.value().find("range"); r && r->is_object()) {
    range = ByteRange{static_cast<std::uint64_t>(integer(*r, "offset").value_or(0)),
                      static_cast<std::uint64_t>(integer(*r, "length").value_or(0))};
  }
  auto got = served_range(static_cast<std::uint64_t>(integer(given.value(), "size").value_or(0)), range);
  return written([&](json::Writer& w) {
    w.begin_object().key("offset").integer(static_cast<std::int64_t>(got.offset));
    w.key("length").integer(static_cast<std::int64_t>(got.length)).end_object();
  });
}

Shown blobs_listed(Given given) {
  auto event = *given.value().find("event");
  auto blobs = listed_bytes(event);
  if (!blobs) return json::to_string(event);
  return written([&](json::Writer& w) {
    w.begin_object();
    for (auto m : event.members()) {
      if (m.key != "blobs") w.key(m.key).value(m.value);
    }
    w.key("blobs").raw(*blobs).end_object();
  });
}

// The canonical form (RFC 8785): keys in the order of their UTF-16 units.
std::u16string utf16(std::string_view s) {
  std::u16string out;
  for (std::size_t i = 0; i < s.size();) {
    auto lead = static_cast<unsigned char>(s[i]);
    std::size_t n = lead < 0x80 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
    std::uint32_t c = n == 1 ? lead : lead & (0xFFU >> (n + 1));
    for (std::size_t j = 1; j < n; ++j) c = c << 6 | (static_cast<unsigned char>(s[i + j]) & 0x3FU);
    i += n;
    if (c >= 0x10000) {
      out += static_cast<char16_t>(0xD7C0 + (c >> 10));
      out += static_cast<char16_t>(0xDC00 + (c & 0x3FF));
    } else {
      out += static_cast<char16_t>(c);
    }
  }
  return out;
}
void write_canonical(json::Writer& w, json::Value v) {
  if (v.is_array()) {
    w.begin_array();
    for (auto item : v.items()) write_canonical(w, item);
    w.end_array();
  } else if (v.is_object()) {
    std::map<std::u16string, json::Member> members;
    for (auto m : v.members()) members.emplace(utf16(m.key), m);
    w.begin_object();
    for (const auto& [_, m] : members) {
      w.key(m.key);
      write_canonical(w, m.value);
    }
    w.end_object();
  } else {
    w.value(v);
  }
}

Shown value_size(Given given) {
  auto value = json::parse_shared(text(given.value(), "raw"));
  if (!value) return threw(value.error());
  auto bytes = json::to_string(value->value()).size();
  return written([&](json::Writer& w) {
    w.begin_object().key("jcs").string(written([&](json::Writer& c) { write_canonical(c, value->value()); }));
    w.key("bytes").integer(static_cast<std::int64_t>(bytes)).key("spills").boolean(bytes > kSpillOverBytes);
    w.end_object();
  });
}

Shown value_ref(Given given) {
  auto named = given.value().find_string("ref");
  if (!named) return std::string(R"({"value":null})");
  auto ref = *named;
  auto read = read_ref(ref);
  return written([&](json::Writer& w) {
    w.begin_object();
    if (read) {
      w.key("read").value(read->value());
    } else {
      w.key("unread").boolean(true);
    }
    w.key("value").value(ref_value(ref).value()).end_object();
  });
}

Shown value_ref_of(Given given) {
  auto prose = given.value().find_string("text");
  return json::to_string((prose ? text_ref(*prose) : json_ref(*given.value().find("json"))).value());
}

Shown value_positions(Given given) {
  auto paths = payload_paths(text(given.value(), "kind"), *given.value().find("data"));
  return written([&](json::Writer& w) {
    w.begin_array();
    for (auto p : paths) w.string(p);
    w.end_array();
  });
}

Shown value_too_large(Given given) {
  auto v = given.value();
  auto event = given.at(*v.find("event"));
  // A long text a row asks for at a path instead of spelling it out.
  if (auto pad = v.find("pad")) {
    auto chars = static_cast<std::size_t>(integer(*pad, "chars").value_or(0));
    json::Edit edit{text(*pad, "path"), "\"" + std::string(chars, 'x') + "\""};
    event = *json::parse_shared(json::edited(event.value(), std::span(&edit, 1)), kRowDepth);
  }
  auto over = integer(v, "over");
  auto why = too_large(event.value(), over ? std::optional(static_cast<std::size_t>(*over)) : std::nullopt,
                       static_cast<std::size_t>(integer(v, "room").value_or(0)));
  if (!why) return std::string(R"("fits")");
  return written([&](json::Writer& w) { w.begin_object().key("tooLarge").string(*why).end_object(); });
}

Shown reading_fill(Given given) {
  auto v = given.value();
  std::map<std::string, std::string, std::less<>> blobs;
  if (auto held = v.find("blobs")) {
    for (auto m : held->members()) {
      auto stored = from_hex(m.value.string());
      if (!stored) return threw(stored.error());
      blobs.emplace(m.key, std::move(*stored));
    }
  }
  StoredBlob stored = [&](std::string_view blob) -> Result<std::optional<std::string>, Failure> {
    auto it = blobs.find(blob);
    return it == blobs.end() ? std::nullopt : std::optional<std::string>(it->second);
  };
  Erased erased;
  for (auto e : v.find("events")->items()) erased.add(e);
  std::vector<json::Shared> events;
  std::vector<AbsentValue> absent;
  for (auto e : v.find("events")->items()) {
    auto filled = fill(given.at(e), erased, stored);
    if (!filled) return std::string(R"({"threw":true})");
    events.push_back(std::move(*filled));
    add_absent_values(events.back().value(), absent);
  }
  return written([&](json::Writer& w) {
    w.begin_object().key("events").begin_array();
    for (const auto& e : events) w.value(e.value());
    w.end_array().key("absent");
    write_absent(w, absent);
    w.end_object();
  });
}

// --- the log store ---

Shown log_append_verdict(Given given) {
  auto v = given.value();
  auto request = *v.find("request");
  auto expected = integer(request, "expectedSeq");
  std::vector<Event> events;
  for (auto e : request.find("events")->items()) {
    // An append's events have no seq: their places are the store's to give.
    auto seq = expected.value_or(0) + 1 + static_cast<std::int64_t>(events.size());
    auto placed = written([&](json::Writer& w) {
      w.begin_object().key("seq").integer(seq);
      for (auto m : e.members()) w.key(m.key).value(m.value);
      w.end_object();
    });
    auto event = parse_event(std::move(placed));
    if (!event) return threw(joined(event.error().issues));
    events.push_back(std::move(*event));
  }
  auto placed = v.find("placed");
  LogFacts facts{integer(v, "head").value_or(0), integer(v, "current").value_or(0),
                 [&](std::string_view id) { return placed ? integer(*placed, id).value_or(0) : 0; }};
  auto run_id = text(request, "runId");
  auto answer = append_verdict(facts, {run_id, expected, integer(request, "lease").value_or(0), events});
  if (!answer) return std::string(R"("write")");
  if (*answer) {
    return written([&](json::Writer& w) {
      w.begin_object().key("ok").boolean(true).key("head").integer((*answer)->head).end_object();
    });
  }
  switch (answer->error()) {
    case AppendError::lease_lost: return refused("LeaseLost");
    case AppendError::sequence_conflict: return refused("SequenceConflict");
    case AppendError::duplicate_event: return refused("DuplicateEvent");
    default: return threw("a verdict that is none");
  }
}

// --- names and endpoints ---

std::string judged(const std::optional<NameRefusal>& refusal) {
  return refusal ? refused(to_string(refusal->reason)) : std::string(kAccepted);
}
std::optional<NameRefusal> name_judgement(json::Value given) {
  auto grammar = given.find_string("grammar");
  auto value = given.find_string("value").value_or("");
  if (grammar == "name") return name_refusal(value);
  if (grammar == "pattern") return pattern_refusal(value);
  return word_pattern_refusal(value);
}

Shown name_judge(Given given) {
  return judged(name_judgement(given.value()));
}
Shown name_message(Given given) {
  auto refusal = name_judgement(given.value());
  return written([&](json::Writer& w) {
    if (refusal) {
      w.string(refusal->message);
    } else {
      w.null();
    }
  });
}
Shown name_word(Given given) {
  auto word = parse_word(given.value().string());
  if (!word) return judged(word.error());
  return written([&](json::Writer& w) {
    w.begin_object().key("kind").string(word->kind).key("value").string(word->value);
    if (word->pool) w.key("pool").string(*word->pool);
    w.end_object();
  });
}
Shown name_match(Given given) {
  auto v = given.value();
  auto pattern = text(v, "pattern"), value = text(v, "value");
  bool matches = v.find_string("grammar") == "name" ? match_name(pattern, value) : match_word(pattern, value);
  return std::string(matches ? "true" : "false");
}

Shown transport_endpoint(Given given) {
  auto v = given.value();
  EndpointOptions options;
  auto insecure = v.find("insecure");
  options.insecure = insecure && insecure->is_bool() && insecure->boolean();
  if (auto ca = v.find_string("ca")) options.ca = std::string(*ca);
  if (auto pin = v.find_string("pin")) options.pin = std::string(*pin);
  auto refusal = endpoint_refusal(text(v, "endpoint"), options);
  return refusal ? refused(refusal->reason) : std::string(kAccepted);
}

// --- directors ---

Shown director_commands(Given given) {
  auto held = held_modules(given.value());
  if (!held) return threw(held.error());
  auto commands = parse_commands(given.at(*given.value().find("commands")));
  auto why = commands ? check_commands(*commands, "the director", held->modules) : std::optional(commands.error());
  if (!why) return std::string(kAccepted);
  return written([&](json::Writer& w) { w.begin_object().key("why").string(*why).end_object(); });
}

// A director as a row names it: a ref, a hash and those it reaches.
class Named final : public Director {
 public:
  explicit Named(json::Value v) : ref_(text(v, "ref")), hash_(text(v, "hash")) {
    if (auto reached = v.find("directors")) {
      for (auto d : reached->items()) reached_.push_back(owned_.emplace_back(std::make_unique<Named>(d)).get());
    }
  }
  std::string_view ref() const override { return ref_; }
  std::string_view hash() const override { return hash_; }
  std::span<Director* const> directors() const override { return reached_; }
  Decision decide(const RunState&, const Cause&) override { return std::vector<Command>{}; }

 private:
  std::string ref_, hash_;
  std::vector<std::unique_ptr<Named>> owned_;
  std::vector<Director*> reached_;
};

Shown director_registry(Given given) {
  auto v = given.value();
  std::vector<std::unique_ptr<Named>> all;
  auto named = [&](std::string_view key) {
    std::vector<Director*> out;
    if (auto list = v.find(key)) {
      for (auto d : list->items()) out.push_back(all.emplace_back(std::make_unique<Named>(d)).get());
    }
    return out;
  };
  auto current = named("directors"), previous = named("previous");
  Directors directors(std::move(current), std::move(previous));
  if (directors.problem()) return std::string(R"({"threw":true})");
  return written([&](json::Writer& w) {
    w.begin_array();
    for (auto ask : v.find("asks")->items()) {
      const auto* d = directors.resolve(text(ask, "ref"), ask.find_string("hash"));
      if (d != nullptr) {
        w.string(d->hash());
      } else {
        w.null();
      }
    }
    w.end_array();
  });
}

struct Subject {
  std::string_view name;
  Shown (*ask)(Given);
};
constexpr Subject kSubjects[] = {
    {"event.parse", event_parse},
    {"event.issues", event_issues},
    {"event.kind", event_kind},
    {"run.transition", run_transition},
    {"run.replay", run_replay},
    {"run.fold", run_fold},
    {"run.read", run_read},
    {"module.read", module_read},
    {"value.held", value_held},
    {"port.hydrate", port_hydrate},
    {"port.redact", port_redact},
    {"port.transient", port_transient},
    {"port.context", port_context_of},
    {"port.envelope-hash", envelope_hash},
    {"blobs.name", blob_named},
    {"blobs.servedRange", blob_range},
    {"blobs.listed", blobs_listed},
    {"value.size", value_size},
    {"value.ref", value_ref},
    {"value.ref-of", value_ref_of},
    {"value.positions", value_positions},
    {"value.too-large", value_too_large},
    {"reading.fill", reading_fill},
    {"log.append-verdict", log_append_verdict},
    {"name.judge", name_judge},
    {"name.message", name_message},
    {"name.word", name_word},
    {"name.match", name_match},
    {"transport.endpoint", transport_endpoint},
    {"director.commands", director_commands},
    {"director.registry", director_registry},
};

}  // namespace

std::vector<std::string_view> subjects() {
  std::vector<std::string_view> names;
  for (const auto& s : kSubjects) names.push_back(s.name);
  return names;
}

std::optional<Shown> ask(std::string_view subject, const json::Shared& given) {
  for (const auto& s : kSubjects) {
    if (s.name == subject) return s.ask(given);
  }
  return std::nullopt;
}

}  // namespace corbits::testee
