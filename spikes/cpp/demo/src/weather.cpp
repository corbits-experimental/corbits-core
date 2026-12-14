#include "intx/demo/weather.hpp"

#include <vector>

#include "intx/executor.hpp"
#include "intx/memory.hpp"
#include "intx/transition.hpp"

namespace intx::demo {
namespace {

constexpr std::string_view kTools =
    R"([{"name":"weather","description":"Current weather for a city",)"
    R"("inputSchema":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}])";
constexpr std::string_view kSource = R"({"sourceId":"fake","model":"fake-weather"})";

json::Shared doc(std::string text) {
  return *json::parse_shared(std::move(text));
}

Command append(std::string_view kind, std::string data) {
  return Append{std::string(kind), doc(std::move(data))};
}

std::string turn(std::string_view role, std::string_view content_json, std::string_view at) {
  std::string out;
  json::Writer w(out);
  w.begin_object().key("turn").begin_object().key("role").string(role).key("content").raw(content_json);
  w.key("at").string(at).end_object().end_object();
  return out;
}

std::string text_blocks(std::string_view text) {
  std::string out;
  json::Writer(out)
      .begin_array()
      .begin_object()
      .key("type")
      .string("text")
      .key("text")
      .string(text)
      .end_object()
      .end_array();
  return out;
}

// An inference over the first `conversation` turns, under an id the cause's
// seq makes unique.
Command infer(std::size_t conversation, std::int64_t seq) {
  std::string input;
  json::Writer w(input);
  w.begin_object().key("source").raw(kSource).key("conversation").integer(static_cast<std::int64_t>(conversation));
  w.key("tools").raw(kTools).end_object();
  return Issue{"inference", "complete", doc(std::move(input)), "inference-" + std::to_string(seq)};
}

std::string text_of(json::Value content) {
  std::string out;
  for (auto block : content.items()) {
    if (block.find_string("type") == "text") out += block.find_string("text").value_or("");
  }
  return out;
}

Decision on_inference(const RunState& state, const OutcomeCause& c, json::Value result) {
  std::vector<Command> out;
  auto ok = result.find("ok");
  if (!ok || !ok->boolean()) {
    // A call lost mid-flight, or a model that failed: ask again, a few times.
    if (state.usage.attempts - state.usage.assistant_turns >= 3)
      return std::vector<Command>{Fail{doc(R"({"message":"the model kept failing"})")}};
    out.push_back(infer(state.conversation.size(), c.event.seq()));
    return out;
  }
  auto output = *result.find("output");
  auto t = *output.find("turn");
  out.push_back(Append{"turn.appended", doc("{\"turn\":" + json::to_string(t) + "}")});
  std::string usage;
  json::Writer(usage).begin_object().key("usage").value(*output.find("usage")).key("source").raw(kSource).end_object();
  out.push_back(Append{"usage.recorded", doc(std::move(usage))});
  std::size_t n = 0;
  for (auto block : t.find("content")->items()) {
    if (block.find_string("type") != "tool_call") continue;
    std::string input;
    json::Writer w(input);
    w.begin_object().key("call").begin_object();
    for (const char* key : {"id", "name", "arguments"}) w.key(key).value(*block.find(key));
    w.end_object().key("grants").begin_array().end_array().end_object();
    out.push_back(Issue{"tools", "run", doc(std::move(input)),
                        "tool-" + std::to_string(c.event.seq()) + "-" + std::to_string(n++)});
  }
  if (n == 0) {
    std::string done;
    json::Writer(done).begin_object().key("ref").string("text:" + text_of(*t.find("content"))).end_object();
    out.push_back(Complete{doc(std::move(done))});
  }
  return out;
}

Decision on_tool(const RunState& state, const OutcomeCause& c, json::Value result) {
  auto call = *c.intent.data().find("input")->find("call");
  std::string block;
  json::Writer w(block);
  w.begin_array().begin_object().key("type").string("tool_result").key("callId").value(*call.find("id"));
  auto ok = result.find("ok");
  if (ok && ok->boolean()) {
    auto content = *result.find("output")->find("result")->find("content");
    w.key("content").raw(content.is_string() ? text_blocks(content.string()) : json::to_string(content));
  } else {
    auto message = result.find("error")->find_string("message").value_or("");
    w.key("content").raw(text_blocks(message)).key("isError").boolean(true);
  }
  w.end_object().end_array();
  std::vector<Command> out;
  out.push_back(append("turn.appended", turn("user", block, c.event.at())));
  out.push_back(infer(state.conversation.size() + 1, c.event.seq()));
  return out;
}

}  // namespace

Decision WeatherDirector::decide(const RunState& state, const Cause& cause) {
  if (const auto* started = std::get_if<Started>(&cause)) {
    auto payload = state.status.trigger.empty() ? std::nullopt : state.status.trigger.value().find("payload");
    auto question = payload ? payload->find_string("text").value_or("") : "";
    std::vector<Command> out;
    out.push_back(append("turn.appended", turn("user", text_blocks(question), started->at)));
    out.push_back(infer(state.conversation.size() + 1, state.head));
    return out;
  }
  const auto* outcome = std::get_if<OutcomeCause>(&cause);
  if (outcome == nullptr) return std::vector<Command>{};  // it takes no messages
  auto result = *outcome->event.data().find("result");
  if (outcome->event.is(Kernel::outcome_inference_complete)) return on_inference(state, *outcome, result);
  if (outcome->event.is(Kernel::outcome_tools_run)) return on_tool(state, *outcome, result);
  return std::vector<Command>{};
}

void FakePorts::call(const PortCall& call, Reply reply) {
  auto input = call.input.value();
  std::string out;
  json::Writer w(out);
  if (call.op->port == Port::tools) {
    w.begin_object().key("ok").boolean(true).key("output").begin_object().key("result").begin_object();
    w.key("callId").value(*input.find("call")->find("id")).key("content").string("18C and sunny");
    w.end_object().end_object().end_object();
    return reply(doc(std::move(out)));
  }
  if (model_hangs_) return;
  bool answered = false;  // whether the conversation already holds the tool's result
  for (auto t : input.find("turns")->items()) {
    for (auto block : t.find("content")->items()) answered = answered || block.find_string("type") == "tool_result";
  }
  w.begin_object().key("ok").boolean(true).key("output").begin_object();
  w.key("turn").begin_object().key("role").string("assistant").key("content").begin_array();
  if (answered) {
    w.begin_object().key("type").string("text").key("text").string(kReply).end_object();
  } else {
    w.begin_object().key("type").string("tool_call").key("id").string("call-1").key("name").string("weather");
    w.key("arguments").begin_object().key("city").string("Paris").end_object().end_object();
  }
  w.end_array().key("model").string("fake-weather").key("at").string(clock_.now()).end_object();
  w.key("usage").raw(R"({"input":100,"output":10,"cacheRead":0,"cacheWrite":0,"thinking":0})");
  w.key("stopReason").string(answered ? "end" : "tool-use").end_object().end_object();
  reply(doc(std::move(out)));
}

std::string TickClock::now() {
  // Days to a civil date (Hinnant's algorithm), so no C time functions.
  auto ms = epoch_ms_ + static_cast<std::int64_t>(ticks_.now_ms());
  auto days = ms / 86400000;
  auto in_day = ms % 86400000;
  auto z = days + 719468;
  auto era = z / 146097;
  auto doe = z - era * 146097;
  auto yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  auto doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  auto mp = (5 * doy + 2) / 153;
  auto d = doy - (153 * mp + 2) / 5 + 1;
  auto m = mp < 10 ? mp + 3 : mp - 9;
  auto y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  auto two = [](std::int64_t v) { return std::string(v < 10 ? "0" : "") + std::to_string(v); };
  auto three = [&](std::int64_t v) { return std::string(v < 100 ? "0" : "") + two(v); };
  return std::to_string(y) + "-" + two(m) + "-" + two(d) + "T" + two(in_day / 3600000) + ":" +
         two(in_day / 60000 % 60) + ":" + two(in_day / 1000 % 60) + "." + three(in_day % 1000) + "Z";
}

DemoReport run_demo(Ticks& ticks, std::int64_t epoch_ms) {
  MemoryLogStore log;
  MemoryLease lease;
  MemoryInbox inbox;
  TickClock clock(ticks, epoch_ms);
  CountingIds ids("dev");
  FakePorts ports(clock, false);
  WeatherDirectors directors;
  DemoReport report{{RunOutcome::refused, 0, std::nullopt}, 0, 0, 0, false, {}};
  constexpr std::string_view kRun = "run-device-1";
  if (!start_run(log, lease, clock, ids, kRun, "What is the weather in Paris?")) return report;

  Executor executor({"device", log, lease, inbox, &ports, directors, clock, ids, ticks, 30000});
  auto handle = executor.run(kRun);
  if (!handle) return report;
  while (!handle->done()) {
    // Nothing here waits on the world, so a pump that moves nothing would
    // never move again.
    if (!executor.pump()) break;
  }
  if (!handle->done()) executor.stop();
  report.result = handle->result();

  auto events = log.read(kRun, 1);
  if (!events) return report;
  RunState state;
  report.every_event_valid = true;
  for (const auto& e : *events) {
    if (validate_transition(state, e)) report.every_event_valid = false;
    reduce(state, e);
    report.log_bytes += to_json(e).size();
    report.held_bytes += e.footprint();
  }
  report.events = state.head;
  for (const auto& entry : state.conversation) {
    auto t = entry.turn.value();
    if (t.find_string("role") == "assistant") report.reply = text_of(*t.find("content"));
  }
  return report;
}

bool start_run(LogStore& log, Lease& lease, Clock& clock, Ids& ids, std::string_view run_id,
               std::string_view question) {
  auto acquired = lease.acquire(run_id, "node", 30000);
  const auto* granted = std::get_if<Granted>(&acquired);
  if (granted == nullptr) return false;
  std::string data;
  json::Writer w(data);
  w.begin_object().key("directorRef").string(kWeatherRef).key("trigger").begin_object();
  w.key("type").string("message").key("payload").begin_object().key("text").string(question);
  w.end_object().end_object().end_object();
  auto id = ids.next();
  auto at = clock.now();
  auto event = make_event({run_id, 1, id, at, std::nullopt, {"node", granted->lease}}, "run.started", data);
  bool ok = event && log.append({run_id, 0, granted->lease, std::span<const Event>(&*event, 1)});
  lease.release(run_id, granted->lease, true);
  return ok;
}

}  // namespace intx::demo
