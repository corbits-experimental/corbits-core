#include "corbits/memory.hpp"

#include <algorithm>

#include "corbits/blobs.hpp"

namespace corbits {

std::optional<Result<Appended, AppendError>> append_verdict(const LogFacts& facts, const AppendRequest& r) {
  using Verdict = Result<Appended, AppendError>;
  auto first = r.expected_seq.value_or(0) + 1;
  bool there = !r.events.empty();
  for (std::size_t i = 0; there && i < r.events.size(); ++i) {
    there = facts.placed(r.events[i].id()) == first + static_cast<std::int64_t>(i);
  }
  if (there) return Verdict(Appended{facts.head, false});
  if (r.lease < facts.lease) return Verdict(Err{AppendError::lease_lost});
  if (r.events.empty()) return std::nullopt;
  if (r.expected_seq != facts.head) return Verdict(Err{AppendError::sequence_conflict});
  for (std::size_t i = 0; i < r.events.size(); ++i) {
    auto id = r.events[i].id();
    if (r.events[i].seq() != first + static_cast<std::int64_t>(i)) return Verdict(Err{AppendError::sequence_conflict});
    auto before = r.events.first(i);
    bool twice = std::any_of(before.begin(), before.end(), [&](const Event& x) { return x.id() == id; });
    if (twice || facts.placed(id) != 0) return Verdict(Err{AppendError::duplicate_event});
  }
  return std::nullopt;
}

Result<Appended, AppendError> MemoryLogStore::append(const AppendRequest& r) {
  auto& run = runs_[std::string(r.run_id)];
  auto placed = [&](std::string_view id) -> std::int64_t {
    auto it = std::find_if(run.events.begin(), run.events.end(), [&](const Event& e) { return e.id() == id; });
    return it == run.events.end() ? 0 : it->seq();
  };
  auto answer = append_verdict({static_cast<std::int64_t>(run.events.size()), run.lease, placed}, r);
  if (answer) return *answer;
  run.events.insert(run.events.end(), r.events.begin(), r.events.end());
  run.lease = r.lease;
  return Appended{static_cast<std::int64_t>(run.events.size()), false};
}

Result<std::vector<Event>, Failure> MemoryLogStore::read(std::string_view run_id, std::int64_t from_seq) {
  auto it = runs_.find(run_id);
  if (it == runs_.end()) return std::vector<Event>{};
  const auto& events = it->second.events;
  auto from = static_cast<std::size_t>(std::max<std::int64_t>(from_seq, 1) - 1);
  if (from >= events.size()) return std::vector<Event>{};
  return std::vector<Event>(events.begin() + static_cast<std::ptrdiff_t>(from), events.end());
}

namespace {
std::string_view input_id(const json::Shared& input) {
  auto data = input.value().find("data");
  return data ? data->find_string("inputId").value_or("") : "";
}
}  // namespace

void MemoryInbox::push(std::string_view run_id, json::Shared input) {
  auto& q = queues_[std::string(run_id)];
  auto id = input_id(input);
  if (std::none_of(q.begin(), q.end(), [&](const json::Shared& x) { return input_id(x) == id; })) {
    q.push_back(std::move(input));
  }
}

Result<std::vector<json::Shared>, Failure> MemoryInbox::pull(std::string_view run_id, std::size_t max) {
  auto it = queues_.find(run_id);
  if (it == queues_.end()) return std::vector<json::Shared>{};
  const auto& q = it->second;
  return std::vector<json::Shared>(q.begin(), q.begin() + static_cast<std::ptrdiff_t>(std::min(max, q.size())));
}

void MemoryInbox::ack(std::string_view run_id, std::span<const std::string> ids) {
  auto it = queues_.find(run_id);
  if (it == queues_.end()) return;
  std::erase_if(it->second,
                [&](const json::Shared& x) { return std::find(ids.begin(), ids.end(), input_id(x)) != ids.end(); });
}

Acquired MemoryLease::acquire(std::string_view run_id, std::string_view executor_id, std::uint32_t) {
  auto& l = leases_[std::string(run_id)];
  if (l.held != 0) return HeldBy{l.executor_id};
  l.held = ++l.last;
  l.executor_id = std::string(executor_id);
  return Granted{l.held};
}

Renewal MemoryLease::renew(std::string_view run_id, std::int64_t lease, std::uint32_t) {
  auto it = leases_.find(run_id);
  bool held = it != leases_.end() && it->second.held != 0 && it->second.held == lease;
  return held ? Renewal::renewed : Renewal::lost;
}

bool MemoryLease::release(std::string_view run_id, std::int64_t lease, bool) {
  auto it = leases_.find(run_id);
  if (it != leases_.end() && it->second.held == lease) it->second.held = 0;
  return true;
}

const std::string* MemoryBlobStore::find(std::string_view run_id, std::string_view blob) const {
  auto run = runs_.find(run_id);
  if (run == runs_.end()) return nullptr;
  auto held = run->second.find(blob);
  return held == run->second.end() ? nullptr : &held->second;
}

Result<PutBlob, Failure> MemoryBlobStore::put(std::string_view run_id, std::string_view content) {
  std::string stored(kSaltBytes, '\0');
  salt_(std::span(reinterpret_cast<std::uint8_t*>(stored.data()), stored.size()));
  stored += content;
  auto name = blob_name(stored);
  runs_[std::string(run_id)].insert_or_assign(name, std::move(stored));
  return PutBlob{std::move(name), content.size()};
}

Result<BlobPart, Failure> MemoryBlobStore::get(std::string_view run_id, std::string_view blob, std::uint64_t offset,
                                               std::span<std::uint8_t> into) {
  const auto* held = find(run_id, blob);
  if (held == nullptr) {
    return Err{failure("absent", "run " + std::string(run_id) + " does not hold blob " + std::string(blob))};
  }
  auto content = std::string_view(*held).substr(kSaltBytes);
  auto range = served_range(content.size(), ByteRange{offset, into.size()});
  auto part = content.substr(static_cast<std::size_t>(range.offset), static_cast<std::size_t>(range.length));
  std::copy(part.begin(), part.end(), into.begin());
  return BlobPart{content.size(), part.size()};
}

Result<std::optional<std::string>, Failure> MemoryBlobStore::stored(std::string_view run_id, std::string_view blob) {
  const auto* held = find(run_id, blob);
  return held == nullptr ? std::nullopt : std::optional<std::string>(*held);
}

}  // namespace corbits
