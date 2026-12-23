// The log store, lease and inbox in memory: what a device without a server
// runs on, and what the tests run the executor over.
#pragma once

#include <functional>
#include <map>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "corbits/ports.hpp"

namespace corbits {

// What a log store knows of a run when an append comes.
struct LogFacts {
  std::int64_t head = 0;
  std::int64_t lease = 0;  // the greatest accepted
  // Where the log holds an event's id; 0 when it does not.
  std::function<std::int64_t(std::string_view id)> placed;
};

// How a log store answers an append without writing it, or none: the batch
// is to be written. A batch already there whole is a retry, answered before
// anything else is judged.
[[nodiscard]] std::optional<Result<Appended, AppendError>> append_verdict(const LogFacts& facts,
                                                                          const AppendRequest& request);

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
  Renewal renew(std::string_view run_id, std::int64_t lease, std::uint32_t ttl_ms) override;
  bool release(std::string_view run_id, std::int64_t lease, bool unfinished) override;

 private:
  struct Held {
    std::int64_t last = 0;  // the last lease handed out
    std::int64_t held = 0;  // the holder's, while held
    std::string executor_id;
  };
  std::map<std::string, Held, std::less<>> leases_;
};

// Each run's blobs in memory. The salt is the host's to draw: `salt` fills
// its bytes from a source no one can guess, a device's random number
// generator.
class MemoryBlobStore final : public BlobStore {
 public:
  using Salt = std::function<void(std::span<std::uint8_t>)>;
  explicit MemoryBlobStore(Salt salt) : salt_(std::move(salt)) {}
  Result<PutBlob, Failure> put(std::string_view run_id, std::string_view content) override;
  Result<BlobPart, Failure> get(std::string_view run_id, std::string_view blob, std::uint64_t offset,
                                std::span<std::uint8_t> into) override;
  Result<std::optional<std::string>, Failure> stored(std::string_view run_id, std::string_view blob) override;

 private:
  [[nodiscard]] const std::string* find(std::string_view run_id, std::string_view blob) const;
  Salt salt_;
  std::map<std::string, std::map<std::string, std::string, std::less<>>, std::less<>> runs_;
};

}  // namespace corbits
