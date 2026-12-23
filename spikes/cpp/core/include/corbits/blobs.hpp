// The values of an event that may leave the log (§3.7): where they sit in
// each kind's data, the blobs that name them, and how they come back. A
// carrier is anything with a `kind`, a `data` and maybe `blobs`: an event,
// or an input on its way to be one.
#pragma once

#include <cstdint>
#include <functional>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "corbits/event.hpp"
#include "corbits/json.hpp"
#include "corbits/result.hpp"
#include "corbits/state.hpp"

namespace corbits {

inline constexpr std::size_t kSaltBytes = 16;  // what a blob's stored form opens with
inline constexpr std::size_t kSpillOverBytes = 16384;
inline constexpr std::uint64_t kMaxBlobBytes = 64ULL * 1024 * 1024;

// `sha256-<hex>` of a blob's stored bytes, its salt and then its content.
[[nodiscard]] std::string blob_name(std::string_view stored);

struct ByteRange {
  std::uint64_t offset = 0;
  std::uint64_t length = 0;
};
// The part of `size` bytes a range asks for, cut to them.
[[nodiscard]] ByteRange served_range(std::uint64_t size, std::optional<ByteRange> range);

// Where the values of a kind sit, as JSON Pointers into its `data`.
[[nodiscard]] std::vector<std::string_view> payload_paths(std::string_view kind, json::Value data);

struct BlobEntry {
  std::string_view path;
  std::string_view blob;
  std::int64_t size = 0;
};
// The entries of a carrier's `blobs` that name spilled values, not bytes a
// payload names itself.
[[nodiscard]] std::vector<BlobEntry> value_entries(json::Value carrier);

// The carrier's `blobs`, as JSON, with every descriptor its payloads hold
// listed; none when there is nothing to add to it.
[[nodiscard]] std::optional<std::string> listed_bytes(json::Value carrier);

// Why a carrier is over the bytes an event may be, or none. `over`: values
// of more bytes than this leave it for a blob store; none when there is no
// store. `room`: what is still to join it.
[[nodiscard]] std::optional<std::string> too_large(json::Value carrier, std::optional<std::size_t> over,
                                                   std::size_t room = 0);

// A spilled value that is not in its place.
struct AbsentValue {
  std::optional<std::int64_t> seq;
  std::string kind, path, blob;
};
void add_absent_values(json::Value carrier, std::vector<AbsentValue>& out);

// What a log's `values.erased` events say is gone.
class Erased {
 public:
  void add(json::Value event);
  [[nodiscard]] bool has(std::int64_t seq, std::string_view path) const;

 private:
  std::int64_t through_ = 0;
  std::set<std::pair<std::int64_t, std::string>> positions_;
};

// The stored bytes of a blob, its salt first; none when it is not held.
using StoredBlob = std::function<Result<std::optional<std::string>, Failure>(std::string_view blob)>;

// The carrier with every value `stored` holds back in its place, but those
// erased. Bytes that do not hash to their name fail it: the store is
// broken, and nothing of it is read.
Result<json::Shared, Failure> fill(json::Shared carrier, const Erased& erased, const StoredBlob& stored);

struct ValuePosition {
  std::int64_t seq = 0;
  std::string path;
};
// Which of `values` the state after `events` still holds, in the order
// given, `state` being the one they follow. A module's state is its
// reducer's own, so its values count as held.
[[nodiscard]] std::vector<ValuePosition> held_values(std::span<const Event> events,
                                                     std::span<const ValuePosition> values, RunState state = {});

}  // namespace corbits
