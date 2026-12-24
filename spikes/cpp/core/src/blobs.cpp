#include "corbits/blobs.hpp"

#include <algorithm>
#include <initializer_list>
#include <unordered_set>

#include "corbits/pointer.hpp"
#include "corbits/sha256.hpp"
#include "corbits/shape.hpp"
#include "corbits/shapes.hpp"

namespace corbits {
namespace {

using enum Kernel;
using Paths = std::initializer_list<std::string_view>;

// The kernel kinds that hold values, and where each does.
Paths kernel_paths(Kernel kind) {
  static constexpr Paths kMessage = {"/message/content", "/message/payload", "/message/attachments"};
  static constexpr Paths kToolResult = {"/result/output/result/content", "/result/output/result/detail",
                                        "/result/output/result/pending/request"};
  static constexpr Paths kOutputRef = {"/output/ref"};
  static constexpr Paths kErrorMessage = {"/error/message"};
  static constexpr Paths kInputRef = {"/input/ref"};
  static constexpr Paths kInputData = {"/input/data"};
  static constexpr Paths kArguments = {"/input/call/arguments"};
  static constexpr Paths kTrigger = {"/trigger/payload"};
  static constexpr Paths kGate = {"/request", "/call/arguments"};
  static constexpr Paths kTurn = {"/turn/content"};
  static constexpr Paths kSummary = {"/summary"};
  static constexpr Paths kTurns = {"/input/turns"};
  static constexpr Paths kContext = {"/input/context"};
  static constexpr Paths kSent = {"/input/message/content", "/input/message/payload", "/input/message/attachments"};
  static constexpr Paths kAnswerTurn = {"/result/output/turn/content"};
  static constexpr Paths kRequest = {"/result/output/request"};
  static constexpr Paths kPayload = {"/payload"};
  static constexpr Paths kEnd = {"/end/output/ref", "/end/error/message"};
  static constexpr Paths kAnswer = {"/answer/content"};
  static constexpr Paths kRefused = {"/message"};
  switch (kind) {
    case run_started: return kTrigger;
    case run_completed:
    case step_completed: return kOutputRef;
    case run_failed:
    case step_failed: return kErrorMessage;
    case step_started:
    case child_spawned: return kInputRef;
    case child_cancel_requested: return kInputData;
    case gate_opened: return kGate;
    case turn_appended: return kTurn;
    case turn_compacted: return kSummary;
    case intent_inference_complete: return kTurns;
    case intent_tools_run:
    case intent_isolation_call: return kArguments;
    case intent_access_decide: return kContext;
    case intent_messaging_send: return kSent;
    case outcome_inference_complete: return kAnswerTurn;
    case outcome_tools_run:
    case outcome_isolation_call: return kToolResult;
    case outcome_access_decide: return kRequest;
    case input_message:
    case message_sent: return kMessage;
    case input_signal: return kPayload;
    case input_child_ended: return kEnd;
    case input_answer: return kAnswer;
    case input_refused: return kRefused;
    default: return {};
  }
}

// Whether a value can leave its event: a number, a boolean and a null have
// no empty form to leave behind.
bool is_spillable(json::Value v) {
  return v.is_string() || v.is_array() || v.is_object();
}
bool is_empty(json::Value v) {
  return v.is_string() ? v.string().empty() : (v.is_array() || v.is_object()) && v.size() == 0;
}
std::string empty_of(json::Value v) {
  return v.is_array() ? "[]" : v.is_object() ? "{}" : R"("")";
}

json::Value data_of(json::Value carrier) {
  return *carrier.find("data");
}
std::string_view kind_of(json::Value carrier) {
  return carrier.find_string("kind").value_or("");
}
std::vector<std::string_view> paths_of(json::Value carrier) {
  return payload_paths(kind_of(carrier), data_of(carrier));
}

// --- bytes a payload names by descriptor ---

struct Descriptor {
  std::string path, blob, media_type;
  std::string size;  // as written
};

void find_descriptors(json::Value v, std::string_view path, std::vector<Descriptor>& found) {
  if (v.is_array()) {
    for (auto item : v.items()) find_descriptors(item, path, found);
  } else if (v.is_object()) {
    auto blob = v.find_string("blob");
    auto media_type = v.find_string("mediaType");
    auto size = v.find("size");
    if (blob && media_type && size && size->is_number() && shape::is_blob_name(*blob) &&
        std::none_of(found.begin(), found.end(),
                     [&](const Descriptor& d) { return d.path == path && d.blob == *blob; })) {
      found.push_back({std::string(path), std::string(*blob), std::string(*media_type), json::to_string(*size)});
    }
    for (auto m : v.members()) find_descriptors(m.value, path, found);
  }
}

// --- sizes ---

// The bytes of a carrier once the values it names in blobs, and with a
// store those over `over` bytes, have left it: the size `kMaxEventBytes`
// bounds.
std::size_t stored_bytes(json::Value carrier, std::optional<std::size_t> over) {
  std::vector<json::Edit> edits;
  auto data = data_of(carrier);
  auto leave = [&](std::string_view path, json::Value v) {
    edits.push_back({"/data" + std::string(path), empty_of(v)});
  };
  auto named = value_entries(carrier);
  for (const auto& e : named) {
    auto v = json::at_pointer(data, e.path);
    if (v && is_spillable(*v)) leave(e.path, *v);
  }
  if (over) {
    for (auto path : paths_of(carrier)) {
      if (std::any_of(named.begin(), named.end(), [&](const BlobEntry& e) { return e.path == path; })) continue;
      auto v = json::at_pointer(data, path);
      if (v && is_spillable(*v) && !is_empty(*v) && json::to_string(*v).size() > *over) leave(path, *v);
    }
  }
  return json::edited(carrier, edits).size();
}

bool is_signed(json::Value data) {
  auto answer = data.find("answer");
  return data.find("sigs") || (answer && answer->find("sigs"));
}

}  // namespace

std::string blob_name(std::string_view stored) {
  return "sha256-" + sha256_hex(stored);
}

ByteRange served_range(std::uint64_t size, std::optional<ByteRange> range) {
  if (!range) return {0, size};
  auto offset = std::min(range->offset, size);
  return {offset, std::min(range->length, size - offset)};
}

std::vector<std::string_view> payload_paths(std::string_view kind, json::Value data) {
  auto of = classify_kind(kind);
  std::vector<std::string_view> paths;
  EventClass cls = EventClass::decision;
  if (const auto* const* kernel = std::get_if<const KernelKind*>(&of)) {
    // A parent's trigger is the node's, all but the input it passes on.
    if ((*kernel)->id == run_started) {
      auto trigger = data.find("trigger");
      if (trigger && trigger->find_string("type") == "parent") return {"/trigger/payload/input/ref"};
    }
    paths = kernel_paths((*kernel)->id);
    cls = (*kernel)->cls;
  } else if (const auto* module = std::get_if<ModuleKind>(&of)) {
    cls = module->cls;
    paths.push_back(cls == EventClass::intent ? "/input" : cls == EventClass::outcome ? "/result/output" : "/data");
  }
  if (cls == EventClass::outcome) paths.push_back("/result/error/message");
  return paths;
}

std::vector<BlobEntry> value_entries(json::Value carrier) {
  std::vector<BlobEntry> out;
  auto blobs = carrier.find("blobs");
  if (!blobs || !blobs->is_array()) return out;
  for (auto entry : blobs->items()) {
    auto path = entry.find_string("path"), blob = entry.find_string("blob");
    if (!path || !blob || entry.find("mediaType")) continue;
    auto size = entry.find("size");
    out.push_back({*path, *blob, size ? json::safe_integer(*size).value_or(0) : 0});
  }
  return out;
}

std::optional<std::string> listed_bytes(json::Value carrier) {
  std::vector<Descriptor> named;
  auto data = data_of(carrier);
  for (auto path : paths_of(carrier)) {
    auto v = json::at_pointer(data, path);
    if (!v) continue;
    // A structured ref is read as the JSON it is.
    if (v->is_string()) {
      if (!v->string().starts_with("json:")) continue;
      if (auto ref = json::parse_shared(std::string(v->string().substr(5)))) find_descriptors(**ref, path, named);
    } else {
      find_descriptors(*v, path, named);
    }
  }
  auto blobs = carrier.find("blobs");
  if (blobs) {
    std::erase_if(named, [&](const Descriptor& d) {
      for (auto entry : blobs->items()) {
        if (entry.find_string("path") == d.path && entry.find_string("blob") == d.blob) return true;
      }
      return false;
    });
  }
  if (named.empty()) return std::nullopt;
  std::string out;
  json::Writer w(out);
  w.begin_array();
  if (blobs) {
    for (auto entry : blobs->items()) w.value(entry);
  }
  for (const auto& d : named) {
    w.begin_object().key("path").string(d.path).key("blob").string(d.blob).key("size").raw(d.size);
    w.key("mediaType").string(d.media_type).end_object();
  }
  w.end_array();
  return out;
}

std::optional<std::string> too_large(json::Value carrier, std::optional<std::size_t> over, std::size_t room) {
  auto bytes = stored_bytes(carrier, over) + room;
  if (bytes <= kMaxEventBytes) return std::nullopt;
  std::string_view fix;
  if (is_signed(data_of(carrier)) && stored_bytes(carrier, 0) + room > kMaxEventBytes) {
    fix = ": its sigs never leave the log, so no blob store makes room; send fewer or smaller signatures";
  } else if (!over) {
    fix = ": give the node a blob store (ports.blobs) and its payloads leave the log";
  }
  return std::string(kind_of(carrier)) + " is " + std::to_string(bytes) + " bytes, over the " +
         std::to_string(kMaxEventBytes) + " an event may be" + std::string(fix);
}

void add_absent_values(json::Value carrier, std::vector<AbsentValue>& out) {
  for (const auto& e : value_entries(carrier)) {
    auto v = json::at_pointer(data_of(carrier), e.path);
    if (!v || !is_empty(*v)) continue;
    auto seq = carrier.find("seq");
    out.push_back({seq ? json::safe_integer(*seq) : std::nullopt, std::string(kind_of(carrier)), std::string(e.path),
                   std::string(e.blob)});
  }
}

void Erased::add(json::Value event) {
  if (kind_of(event) != "values.erased") return;
  auto values = data_of(event).find("values");
  if (!values) {
    auto seq = event.find("seq");
    through_ = std::max(through_, seq ? json::safe_integer(*seq).value_or(0) : 0);
    return;
  }
  for (auto v : values->items()) {
    auto seq = v.find("seq");
    auto path = v.find_string("path");
    if (seq && path) positions_.emplace(json::safe_integer(*seq).value_or(0), std::string(*path));
  }
}

bool Erased::has(std::int64_t seq, std::string_view path) const {
  return seq <= through_ || positions_.contains({seq, std::string(path)});
}

Result<json::Shared, Failure> fill(json::Shared carrier, const Erased& erased, const StoredBlob& stored) {
  auto root = carrier.value();
  auto seq = root.find("seq");
  std::vector<json::Edit> edits;
  for (const auto& e : value_entries(root)) {
    if (seq && erased.has(json::safe_integer(*seq).value_or(0), e.path)) continue;
    auto held = stored(e.blob);
    if (!held) return Err{std::move(held).error()};
    if (!*held) continue;
    auto& bytes = **held;
    auto wrong = [&] {
      return Err{failure("port-error", "blob " + std::string(e.blob) + " is not the bytes it names")};
    };
    if (bytes.size() < kSaltBytes || blob_name(bytes) != e.blob) return wrong();
    auto value = json::parse_shared(bytes.substr(kSaltBytes));
    if (!value) return wrong();
    edits.push_back({"/data" + std::string(e.path), json::to_string(**value)});
  }
  if (edits.empty()) return carrier;
  auto whole = json::parse_shared(json::edited(root, edits));
  if (!whole) return Err{failure("port-error", "an event filled from its blobs is no event: " + whole.error())};
  return std::move(*whole);
}

namespace {

// Text no value of a log starts with by chance.
std::string mark(const ValuePosition& p) {
  return std::string(1, '\0') + "held:" + std::to_string(p.seq) + ":" + p.path;
}

// `token` in the shape of the value it stands in for, so the marked event
// is still one.
std::string stand_in(std::optional<json::Value> v, std::string_view path, std::string_view token) {
  std::string out;
  json::Writer w(out);
  auto text = [&] {
    w.begin_array().begin_object().key("type").string("text").key("text").string(token).end_object().end_array();
  };
  if (v && v->is_string()) {
    w.string(token);
  } else if (v && v->is_array()) {
    if (path.ends_with("/turns") || path.ends_with("/summary")) {
      w.begin_array().begin_object().key("role").string("user").key("content");
      text();
      w.key("at").string("1970-01-01T00:00:00.000Z").end_object().end_array();
    } else if (path.ends_with("/attachments")) {
      w.begin_array().begin_object().key("name").string(token).key("blob").string("sha256-" + std::string(64, '0'));
      w.key("mediaType").string("text/plain").key("size").integer(0).end_object().end_array();
    } else {
      text();
    }
  } else {
    w.begin_object().key(token).boolean(true).end_object();
  }
  return out;
}

void find_strings(json::Value v, std::unordered_set<std::string_view>& found) {
  if (v.is_string()) {
    found.insert(v.string());
  } else if (v.is_array()) {
    for (auto item : v.items()) find_strings(item, found);
  } else if (v.is_object()) {
    for (auto m : v.members()) {
      found.insert(m.key);
      find_strings(m.value, found);
    }
  }
}

}  // namespace

std::vector<ValuePosition> held_values(std::span<const Event> events, std::span<const ValuePosition> values,
                                       RunState state) {
  std::set<std::string> of_modules;
  for (const auto& event : events) {
    Event marked = event;
    for (const auto& p : values) {
      if (p.seq != event.seq()) continue;
      if (event.is_module()) {
        of_modules.insert(mark(p));
        continue;
      }
      json::Edit edit{"/data" + p.path, stand_in(json::at_pointer(marked.data(), p.path), p.path, mark(p))};
      // A position the event has no value at is held by nothing.
      if (auto e = parse_event(json::edited(marked.root(), std::span(&edit, 1)))) marked = std::move(*e);
    }
    reduce(state, marked);
  }
  // Deeper than an event: a state holds events' payloads under views.
  auto folded = json::parse_shared(to_json(state), json::Document::kMaxDepth * 2);
  std::unordered_set<std::string_view> found;
  if (folded) find_strings(**folded, found);
  std::vector<ValuePosition> out;
  for (const auto& p : values) {
    auto m = mark(p);
    if (of_modules.contains(m) || found.contains(m)) out.push_back(p);
  }
  return out;
}

}  // namespace corbits
