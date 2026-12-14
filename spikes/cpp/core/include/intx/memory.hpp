// The log store, lease and inbox in memory: what a device without a server
// runs on, and what the tests run the executor over.
#pragma once

#include <map>
#include <string>
#include <vector>

#include "intx/ports.hpp"

namespace intx {

class MemoryLogStore final : public LogStore {
 public:
  Result<Appended, AppendError> append(const AppendRequest& request) override;
  Result<std::vector<Event>, Failure> read(std::string_view run_id, std::int64_t from_seq) override;

 private:
  struct Run {
    std::vector<Event> events;
    std::int64_t lease = 0;  // the greatest accepted
  };
  std::map<std::string, Run, std::less<>> runs_;
};

class MemoryInbox final : public Inbox {
 public:
  // Queues an input unless one of its id is queued already (§4.3).
  void push(std::string_view run_id, json::Shared input);
  Result<std::vector<json::Shared>, Failure> pull(std::string_view run_id, std::size_t max) override;
  void ack(std::string_view run_id, std::span<const std::string> input_ids) override;

 private:
  std::map<std::string, std::vector<json::Shared>, std::less<>> queues_;
};

// A lease for a device's one node: leases count up per run from 1, and a lease is
// held until released, since no other executor waits to take it over.
class MemoryLease final : public Lease {
 public:
  Acquired acquire(std::string_view run_id, std::string_view executor_id, std::uint32_t ttl_ms) override;
  bool renew(std::string_view run_id, std::int64_t lease, std::uint32_t ttl_ms) override;
  void release(std::string_view run_id, std::int64_t lease, bool unfinished) override;

 private:
  struct Held {
    std::int64_t last = 0;  // the last lease handed out
    std::int64_t held = 0;  // the holder's, while held
    std::string executor_id;
  };
  std::map<std::string, Held, std::less<>> leases_;
};

}  // namespace intx
