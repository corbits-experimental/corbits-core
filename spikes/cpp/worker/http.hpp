// The protocol's HTTP binding, client side: the log store,
// the lease, the inbox and the blob store as a hub serves them, the claim, and a chunked put for bytes still being
// made. Plain http over BSD sockets, which POSIX and lwIP both have; every wait on the network is bounded. The bytes
// travel by a `Stream` a `Dialer` makes, the one place TLS would go.
#pragma once

#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/director.hpp"
#include "corbits/ports.hpp"
#include "corbits/transport.hpp"

namespace corbits::http {

struct Response {
  int status = 0;
  std::string body;
};

// What an answer says before its body: its status, and its
// `corbits-head-length` when it carries bytes after a head.
struct AnswerHead {
  int status = 0;
  std::optional<std::size_t> head_length;
};

// Takes an answer's body as it arrives, a piece at a time; false stops the
// read.
using BodySink = std::function<bool(const AnswerHead& answer, std::span<const char> piece)>;

// Gives a request's body a piece at a time as it is made, waiting for the
// next: an empty piece is its end, nullopt that it was abandoned, which
// cuts the request so the hub keeps nothing of it. A piece stays valid
// until the next is asked for.
using BodySource = std::function<std::optional<std::span<const char>>()>;

// How long a call waits on the network before it fails as unavailable.
// Each bounds one wait, not the whole call, so a large answer that keeps
// coming is read to its end.
struct Timeouts {
  // For a connection to be made. Not the name's lookup, which the
  // resolver bounds.
  std::uint32_t connect_ms = 5000;
  // For the connection to take more of a request.
  std::uint32_t send_ms = 10000;
  // For more of an answer, its first byte or any after. A call the hub
  // may hold (a claim's `waitMs`) waits that much longer for its first.
  std::uint32_t receive_ms = 10000;
};

// What a wait on a stream came to.
enum class Io : std::uint8_t { done, closed, failed, timed_out };

struct Received {
  Io io = Io::failed;
  std::size_t length = 0;
};

// A connection's bytes, under the HTTP code: a TCP socket here; for https,
// a TLS session over one. One call at a time uses a stream, from whichever
// thread made it.
class Stream {
 public:
  virtual ~Stream() = default;
  // Sends every byte of `data`, failing `timed_out` once the connection
  // has taken none for `timeout_ms`.
  virtual Io send(std::string_view data, std::uint32_t timeout_ms) = 0;
  // Receives at least one byte into `into`, waiting at most `timeout_ms`
  // for it; `closed` when the peer ended the connection.
  virtual Received receive(std::span<char> into, std::uint32_t timeout_ms) = 0;
};

// Makes streams to an endpoint. `dial` is called from any thread a call is
// made on, so a dialer holds no state a dial changes.
class Dialer {
 public:
  virtual ~Dialer() = default;
  [[nodiscard]] virtual bool speaks(std::string_view scheme) const = 0;
  virtual Result<std::unique_ptr<Stream>, Failure> dial(const Endpoint& at, std::uint32_t timeout_ms) = 0;
};

// TCP for `http`, with a non-blocking connect bounded by its timeout.
std::unique_ptr<Dialer> plain_dialer();

struct ConnectionOptions {
  Timeouts timeouts;
  // How many connections the calls share. A held call (a claim that waits,
  // a put streamed as it is made) keeps its connection for as long as it
  // lasts, and held calls take at most all but one, so the others always
  // have one: a client that holds n calls at once needs n + 1.
  std::size_t size = 2;
};

// Connections to one hub, shared by the calls of every credential that
// reaches it there (a connection carries any number of
// calls in turn, under any credentials). A call borrows one for its
// length, an open one first so calls in turn stay on one connection, and
// waits for one to be free when none is. Thread-safe.
class Connections {
 public:
  Connections(Endpoint base, ConnectionOptions options = {}, std::unique_ptr<Dialer> dialer = plain_dialer());
  Connections(const Connections&) = delete;
  Connections& operator=(const Connections&) = delete;
  Connections(Connections&&) = delete;
  Connections& operator=(Connections&&) = delete;
  ~Connections() = default;

  // The endpoint judged by the transport rule and spoken by the dialer, or
  // why not; nothing is dialed until the first call.
  static Result<std::shared_ptr<Connections>, Failure> open(std::string_view endpoint, const EndpointOptions& rule,
                                                            ConnectionOptions options = {},
                                                            std::unique_ptr<Dialer> dialer = plain_dialer());

  // The hub's clock as the `Date` of its latest answer gave it, in
  // milliseconds since the epoch, to the second; nullopt before an answer
  // carried one. What a device with no clock of its own sets one from.
  [[nodiscard]] std::optional<std::int64_t> hub_time_ms() const;

 private:
  friend class Hub;

  struct Slot {
    std::unique_ptr<Stream> stream;
    bool busy = false;
  };

  // One connection, the call's alone until it ends.
  class Borrowed {
   public:
    // `held`: a call that may keep it long. `fresh`: one that dials anew.
    Borrowed(Connections& pool, bool held, bool fresh);
    ~Borrowed();
    Borrowed(const Borrowed&) = delete;
    Borrowed& operator=(const Borrowed&) = delete;
    Borrowed(Borrowed&&) = delete;
    Borrowed& operator=(Borrowed&&) = delete;

    // The open stream, or nullptr.
    [[nodiscard]] Stream* stream() const;
    // A new stream in place of any open one.
    Result<Stream*, Failure> dial();
    void close();

   private:
    Connections& pool_;
    std::size_t slot_ = 0;
    bool held_;
  };

  void heard(std::optional<std::int64_t> date_ms);

  Endpoint base_;
  ConnectionOptions options_;
  std::unique_ptr<Dialer> dialer_;
  mutable std::mutex lock_;
  std::condition_variable freed_;
  std::vector<Slot> slots_;
  std::size_t held_ = 0;
  std::optional<std::int64_t> hub_time_ms_;
};

// Calls to a hub under one credential, on connections it may share with
// other credentials' Hubs. Copies share the connections; any thread may
// call.
class Hub {
 public:
  Hub(std::shared_ptr<Connections> connections, std::string token);

  // Fails on a broken connection or a wait that timed out; a non-2xx
  // answer is a Response. A call the hub may hold up to `held_ms` before it
  // answers (a claim's `waitMs`) keeps its connection that long, and waits
  // that much longer for its answer.
  [[nodiscard]] Result<Response, Failure> post(std::string_view route, std::string_view body,
                                               std::uint32_t held_ms = 0) const;
  // Any method, any content type: an operator route's bytes, say.
  [[nodiscard]] Result<Response, Failure> send(std::string_view method, std::string_view route,
                                               std::string_view content_type, std::string_view body) const;
  // A `bytes-in` operation: `head` in JSON and then `bytes`, raw, in one
  // body, from where each lies.
  [[nodiscard]] Result<Response, Failure> post_bytes(std::string_view route, std::string_view head,
                                                     std::string_view bytes) const;
  // A body whose size is not known before it ends, a recording say, sent
  // chunked as `source` gives it and never held whole: the hub counts it
  // instead. A held call, always on a new connection, since a body
  // read from its source cannot be sent again on another.
  [[nodiscard]] Result<Response, Failure> send_chunked(std::string_view method, std::string_view route,
                                                       std::string_view content_type, const BodySource& source) const;
  // A POST whose answer's body goes to `sink` as it arrives, never held
  // whole. A sink that stops early closes the connection.
  [[nodiscard]] Result<AnswerHead, Failure> stream(std::string_view route, std::string_view body,
                                                   const BodySink& sink) const;

 private:
  struct Call {
    std::string_view method, route, content_type, body;
    std::string_view bytes{};  // sent after `body`, which is then their head
    std::uint32_t held_ms = 0;
  };
  [[nodiscard]] Result<AnswerHead, Failure> call(const Call& call, const BodySink& sink) const;
  [[nodiscard]] Result<Response, Failure> collect(const Call& call) const;
  [[nodiscard]] std::string head(std::string_view method, std::string_view route, std::string_view content_type,
                                 std::string_view framing) const;

  std::shared_ptr<Connections> connections_;
  std::string token_;
};

// The content size of each blob named, in the order asked; nullopt for one
// the run does not hold.
Result<std::vector<std::optional<std::uint64_t>>, Failure> stat_blobs(const Hub& hub, std::string_view run_id,
                                                                      std::span<const std::string> blobs);

class HttpLogStore final : public LogStore {
 public:
  explicit HttpLogStore(const Hub& hub) : hub_(hub) {}
  Result<Appended, AppendError> append(const AppendRequest& request) override;
  Result<std::vector<Event>, Failure> read(std::string_view run_id, std::int64_t from_seq) override;

 private:
  const Hub& hub_;
};

class HttpLease final : public Lease {
 public:
  explicit HttpLease(const Hub& hub) : hub_(hub) {}
  Acquired acquire(std::string_view run_id, std::string_view executor_id, std::uint32_t ttl_ms) override;
  Renewal renew(std::string_view run_id, std::int64_t lease, std::uint32_t ttl_ms) override;
  bool release(std::string_view run_id, std::int64_t lease, bool unfinished) override;

 private:
  const Hub& hub_;
};

class HttpInbox final : public Inbox {
 public:
  explicit HttpInbox(const Hub& hub) : hub_(hub) {}
  Result<std::vector<json::Shared>, Failure> pull(std::string_view run_id, std::size_t max) override;
  void ack(std::string_view run_id, std::span<const std::string> input_ids) override;

 private:
  const Hub& hub_;
};

// The run's bytes, raw, outside the codec. A get asks for as many bytes as
// `into` holds and writes what comes there, holding nothing else of the
// content, so a reader with little room reads a large blob a range at a
// time.
class HttpBlobStore final : public BlobStore {
 public:
  explicit HttpBlobStore(const Hub& hub) : hub_(hub) {}
  Result<PutBlob, Failure> put(std::string_view run_id, std::string_view content) override;
  Result<BlobPart, Failure> get(std::string_view run_id, std::string_view blob, std::uint64_t offset,
                                std::span<std::uint8_t> into) override;
  Result<std::optional<std::string>, Failure> stored(std::string_view run_id, std::string_view blob) override;

 private:
  const Hub& hub_;
};

// Why a work call was not answered: the hub refused it (a 4xx but 408 and
// 429, which no retry changes), or it could not be reached or answered
// 408, 429 or 5xx, which the next call may get past.
enum class WorkError : std::uint8_t { refused, unavailable };
struct WorkFailure {
  WorkError error;
  std::string message;
};

// POST /work/identity: the executor id the caller's credential names,
// which it acquires and appends as.
Result<std::string, WorkFailure> identity(const Hub& hub);

// POST /work/claim: run ids worth acquiring, for an executor holding
// `directors` and writing this core's format. With
// `wait_ms`, a claim that finds nothing is held by the hub up to that long
// for a run to offer (the hub caps it at 30 s), a held call on its
// connection.
Result<std::vector<std::string>, WorkFailure> claim(const Hub& hub, std::size_t max, const Directors& directors,
                                                    std::uint32_t wait_ms);

}  // namespace corbits::http
