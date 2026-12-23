#include "corbits/testee/fixtures.hpp"

#include <cstdlib>
#include <deque>
#include <fstream>
#include <sstream>

#include "corbits/pointer.hpp"
#include "corbits/sha256.hpp"

namespace corbits::testee {
namespace {

// How a fixture's state is made of its events: a list per event, input and
// op of what each carried; the version each was written under; or code that
// must not run.
enum class Made : std::uint8_t { lists, versions, traps };

// A module read from the registry. Its shapes point into itself, so it
// stays where it was made.
class Fixture final : public Module {
 public:
  Fixture(json::Shared written, Made made) : written_(std::move(written)), made_(made) {}
  Fixture(const Fixture&) = delete;
  Fixture& operator=(const Fixture&) = delete;

  std::optional<std::string> read() {
    auto v = written_.value();
    spec_.name = v.find_string("name").value_or("");
    spec_.version = json::safe_integer(*v.find("version")).value_or(0);
    if (auto reads = v.find("reads")) {
      for (auto n : reads->items()) reads_.push_back(json::safe_integer(n).value_or(0));
    }
    auto kinds = [&](std::string_view key, std::vector<ModuleKindSpec>& into) {
      for (auto m : v.find(key)->members()) into.push_back({m.key, shape_of(m.value)});
    };
    kinds("events", events_);
    kinds("inputs", inputs_);
    for (auto m : v.find("ops")->members()) {
      auto idempotent = m.value.find("idempotent");
      ops_.push_back({m.key, shape_of(*m.value.find("input")), shape_of(*m.value.find("output")),
                      idempotent && idempotent->boolean()});
    }
    spec_.reads = reads_;
    spec_.events = events_;
    spec_.ops = ops_;
    spec_.inputs = inputs_;
    return problem_;
  }

  const ModuleSpec& spec() const override { return spec_; }

  State init() const override {
    if (made_ == Made::traps) return Err{std::string("module code ran")};
    if (made_ == Made::versions) return *json::parse_shared("[]");
    std::string out;
    json::Writer w(out);
    w.begin_object();
    for (const auto& e : events_) w.key(e.name).begin_array().end_array();
    for (const auto& i : inputs_) w.key(i.name).begin_array().end_array();
    for (const auto& o : ops_) w.key(o.name).begin_array().end_array();
    w.end_object();
    return *json::parse_shared(std::move(out));
  }

  State reduce(const json::Shared& state, const ModuleEvent& event, const RunState&) const override {
    if (made_ == Made::traps) return Err{std::string("module code ran")};
    if (event.cls == EventClass::intent && made_ == Made::lists) return state;
    auto add = [](json::Writer& w, json::Value list, std::string_view item) {
      w.begin_array();
      for (auto held : list.items()) w.value(held);
      w.raw(item).end_array();
    };
    std::string out;
    json::Writer w(out);
    if (made_ == Made::versions) {
      add(w, state.value(), std::to_string(event.version));
    } else {
      auto carried = event.data.find(event.cls == EventClass::outcome ? "result" : "data");
      w.begin_object();
      for (auto m : state.value().members()) {
        w.key(m.key);
        if (m.key == event.name) {
          add(w, m.value, carried ? json::to_string(*carried) : "null");
        } else {
          w.value(m.value);
        }
      }
      w.end_object();
    }
    auto next = json::parse_shared(std::move(out));
    if (!next) return Err{std::move(next).error()};
    return std::move(*next);
  }

 private:
  // The JSON Schema of a registry shape: an object of texts and numbers
  // that takes keys beyond them.
  const shape::Shape* shape_of(json::Value schema) {
    auto& fields = fields_.emplace_back();
    auto properties = schema.find("properties");
    auto required = schema.find("required");
    if (schema.find_string("type") != "object" || !properties) {
      problem_ = "a registry shape this testee cannot read: " + json::to_string(schema);
      return &shapes_.emplace_back(shape::any());
    }
    for (auto p : properties->members()) {
      auto type = p.value.find_string("type");
      if (type != "string" && type != "number") {
        problem_ = "a registry shape this testee cannot read: " + json::to_string(p.value);
      }
      const auto* shape = &shapes_.emplace_back(type == "number" ? shape::number() : shape::string());
      bool must = false;
      if (required) {
        for (auto r : required->items()) must = must || r.string() == p.key;
      }
      fields.push_back({p.key, shape, must});
    }
    return &shapes_.emplace_back(shape::open_object(fields));
  }

  json::Shared written_;
  Made made_;
  ModuleSpec spec_;
  std::optional<std::string> problem_;
  std::deque<shape::Shape> shapes_;
  std::deque<std::vector<shape::Field>> fields_;
  std::vector<std::int64_t> reads_;
  std::vector<ModuleKindSpec> events_, inputs_;
  std::vector<ModuleOpSpec> ops_;
};

}  // namespace

std::filesystem::path conformance_dir() {
  const char* given = std::getenv("INTERCHANGE_CONFORMANCE");
  return given != nullptr ? given : CORBITS_CONFORMANCE_DIR;
}

Result<std::string, std::string> read_file(const std::filesystem::path& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return Err{"cannot read " + path.string()};
  std::ostringstream s;
  s << in.rdbuf();
  return s.str();
}

Result<std::vector<json::Shared>, std::string> run_values(const json::Shared& run) {
  std::vector<json::Shared> out;
  auto v = run.value();
  if (auto log = v.find_string("log")) {
    auto text = read_file(conformance_dir() / "golden" / (std::string(*log) + ".jsonl"));
    if (!text) return Err{std::move(text).error()};
    auto length = v.find("length");
    auto most = length ? json::safe_integer(*length).value_or(0) : INT64_MAX;
    std::istringstream lines(*text);
    for (std::string line; std::getline(lines, line) && static_cast<std::int64_t>(out.size()) < most;) {
      if (line.empty()) continue;
      auto event = json::parse_shared(line);
      if (!event) return Err{std::move(event).error()};
      out.push_back(std::move(*event));
    }
  }
  if (auto events = v.find("events")) {
    for (auto e : events->items()) out.push_back(run.at(e));
  }
  return out;
}

Result<std::vector<Event>, std::string> run_events(const json::Shared& run) {
  auto values = run_values(run);
  if (!values) return Err{std::move(values).error()};
  std::vector<Event> out;
  for (auto& v : *values) {
    auto e = parse_event(std::move(v));
    if (!e) return Err{joined(e.error().issues)};
    out.push_back(std::move(*e));
  }
  return out;
}

Result<std::unique_ptr<Module>, std::string> make_module(std::string_view name) {
  auto text = read_file(conformance_dir() / "modules/registry.json");
  if (!text) return Err{std::move(text).error()};
  auto all = json::parse_shared(std::move(*text));
  if (!all) return Err{std::move(all).error()};
  auto written = all->value().find(name);
  if (!written) return Err{"no module " + std::string(name)};
  auto state = written->find_string("state");
  Made made = state == "versions" ? Made::versions : state == "traps" ? Made::traps : Made::lists;
  auto module = std::make_unique<Fixture>(all->at(*written), made);
  if (auto problem = module->read()) return Err{std::move(*problem)};
  return std::unique_ptr<Module>(std::move(module));
}

std::string to_hex(std::string_view bytes) {
  return corbits::to_hex(std::span(reinterpret_cast<const std::uint8_t*>(bytes.data()), bytes.size()));
}

Result<std::string, std::string> from_hex(std::string_view hex) {
  auto digit = [](char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1; };
  std::string out;
  for (std::size_t i = 0; i + 1 < hex.size(); i += 2) {
    int high = digit(hex[i]), low = digit(hex[i + 1]);
    if (high < 0 || low < 0) return Err{std::string(hex) + " is not hex"};
    out += static_cast<char>(high * 16 + low);
  }
  if (hex.size() % 2 != 0) return Err{std::string(hex) + " is not hex"};
  return out;
}

}  // namespace corbits::testee
