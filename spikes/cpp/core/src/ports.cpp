#include "corbits/ports.hpp"

namespace corbits {
namespace {

std::string handed_name(std::size_t index) {
  return "handed-" + std::to_string(index);
}

// `v` with each `blob` that is a key of handed bytes renamed to what they
// were put as.
void write_named(json::Writer& w, json::Value v, const std::vector<std::string>& names) {
  if (v.is_array()) {
    w.begin_array();
    for (auto item : v.items()) write_named(w, item, names);
    w.end_array();
  } else if (v.is_object()) {
    w.begin_object();
    for (auto m : v.members()) {
      w.key(m.key);
      const std::string* name = nullptr;
      for (std::size_t i = 0; m.key == "blob" && m.value.is_string() && i < names.size(); ++i) {
        if (m.value.string() == handed_name(i)) name = &names[i];
      }
      if (name != nullptr) {
        w.string(*name);
      } else {
        write_named(w, m.value, names);
      }
    }
    w.end_object();
  } else {
    w.value(v);
  }
}

}  // namespace

Result<BlobPart, Failure> CallBytes::read(std::string_view blob, std::uint64_t offset,
                                          std::span<std::uint8_t> into) const {
  if (blobs_ != nullptr) return blobs_->get(run_id_, blob, offset, into);
  return Err{failure("absent", "run " + run_id_ + " does not hold blob " + std::string(blob))};
}

std::string CallBytes::hand(std::string bytes, std::string_view media_type) {
  std::string out;
  json::Writer w(out);
  w.begin_object().key("blob").string(handed_name(handed_.size())).key("mediaType").string(media_type);
  w.key("size").integer(static_cast<std::int64_t>(bytes.size())).end_object();
  handed_.push_back(std::move(bytes));
  return out.substr(1, out.size() - 2);
}

Result<json::Shared, Failure> CallBytes::put_handed(json::Shared output) {
  if (handed_.empty()) return output;
  if (blobs_ == nullptr) {
    return Err{failure("port-error", "the port answered bytes and this executor has no blob store")};
  }
  std::vector<std::string> names;
  for (const auto& bytes : handed_) {
    auto put = blobs_->put(run_id_, bytes);
    if (!put) return Err{failure("port-error", put.error().message)};
    names.push_back(std::move(put->blob));
  }
  handed_.clear();
  std::string out;
  json::Writer w(out);
  write_named(w, output.value(), names);
  return *json::parse_shared(std::move(out));
}

}  // namespace corbits
