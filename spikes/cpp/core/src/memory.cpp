#include "intx/memory.hpp"

#include <algorithm>

namespace intx {

Result<Appended, AppendError> MemoryLogStore::append(const AppendRequest& r) {
  auto& run = runs_[std::string(r.run_id)];
  if (r.lease < run.lease) return Err{AppendError::lease_lost};
  auto head = static_cast<std::int64_t>(run.events.size());
  if (!r.events.empty()) {
    if (r.expected_seq != head) return Err{AppendError::sequence_conflict};
    for (std::size_t i = 0; i < r.events.size(); ++i) {
      const auto& e = r.events[i];
      if (e.seq() != head + 1 + static_cast<std::int64_t>(i)) return Err{AppendError::sequence_conflict};
      auto same_id = [&](const Event& x) { return x.id() == e.id(); };
      if (std::any_of(run.events.begin(), run.events.end(), same_id) ||
          std::any_of(r.events.begin(), r.events.begin() + static_cast<std::ptrdiff_t>(i), same_id)) {
        return Err{AppendError::duplicate_event};
      }
    }
    run.events.insert(run.events.end(), r.events.begin(), r.events.end());
  }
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

bool MemoryLease::renew(std::string_view run_id, std::int64_t lease, std::uint32_t) {
  auto it = leases_.find(run_id);
  return it != leases_.end() && it->second.held != 0 && it->second.held == lease;
}

void MemoryLease::release(std::string_view run_id, std::int64_t lease, bool) {
  auto it = leases_.find(run_id);
  if (it != leases_.end() && it->second.held == lease) it->second.held = 0;
}

}  // namespace intx
