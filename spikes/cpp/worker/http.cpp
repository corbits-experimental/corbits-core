#include "http.hpp"

#include "corbits/blobs.hpp"

#include <fcntl.h>
#include <netdb.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <charconv>
#include <cstring>
#include <utility>

namespace corbits::http {
namespace {

Failure broken(std::string_view route, std::string_view what) {
  return failure("unavailable", std::string(route) + ": " + std::string(what));
}

bool would_block() {
  return errno == EAGAIN || errno == EWOULDBLOCK;
}

// Waits until `fd` can be written, or read, for at most `timeout_ms`.
// select, since lwIP's sockets have it as POSIX's do.
Io ready(int fd, bool writing, std::uint32_t timeout_ms) {
  if (fd >= FD_SETSIZE) return Io::failed;
  for (;;) {
    fd_set set;
    FD_ZERO(&set);
    FD_SET(fd, &set);
    timeval wait{};
    wait.tv_sec = static_cast<decltype(wait.tv_sec)>(timeout_ms / 1000);
    wait.tv_usec = static_cast<decltype(wait.tv_usec)>(timeout_ms % 1000 * 1000);
    int n = ::select(fd + 1, writing ? nullptr : &set, writing ? &set : nullptr, nullptr, &wait);
    if (n > 0) return Io::done;
    if (n == 0) return Io::timed_out;
    if (errno != EINTR) return Io::failed;
  }
}

// A connected socket, non-blocking, so that every wait on it is one
// `ready` bounds.
class SocketStream final : public Stream {
 public:
  explicit SocketStream(int fd) : fd_(fd) {}
  SocketStream(const SocketStream&) = delete;
  SocketStream& operator=(const SocketStream&) = delete;
  SocketStream(SocketStream&&) = delete;
  SocketStream& operator=(SocketStream&&) = delete;
  ~SocketStream() override { ::close(fd_); }

  // A peer that closed answers an error, never a signal that ends the
  // process.
  Io send(std::string_view data, std::uint32_t timeout_ms) override {
#ifdef MSG_NOSIGNAL
    constexpr int kFlags = MSG_NOSIGNAL;
#else
    constexpr int kFlags = 0;
#endif
    for (std::string_view left = data; !left.empty();) {
      auto sent = ::send(fd_, left.data(), left.size(), kFlags);
      if (sent > 0) {
        left.remove_prefix(static_cast<std::size_t>(sent));
      } else if (sent < 0 && would_block()) {
        if (auto io = ready(fd_, true, timeout_ms); io != Io::done) return io;
      } else if (sent == 0 || errno != EINTR) {
        return Io::failed;
      }
    }
    return Io::done;
  }

  Received receive(std::span<char> into, std::uint32_t timeout_ms) override {
    for (;;) {
      auto got = ::recv(fd_, into.data(), into.size(), 0);
      if (got > 0) return {Io::done, static_cast<std::size_t>(got)};
      if (got == 0) return {Io::closed, 0};
      if (would_block()) {
        if (auto io = ready(fd_, false, timeout_ms); io != Io::done) return {io, 0};
      } else if (errno != EINTR) {
        return {Io::failed, 0};
      }
    }
  }

 private:
  int fd_;
};

class PlainDialer final : public Dialer {
 public:
  [[nodiscard]] bool speaks(std::string_view scheme) const override { return scheme == "http"; }

  // Each address the name has, in turn, until one connects.
  Result<std::unique_ptr<Stream>, Failure> dial(const Endpoint& at, std::uint32_t timeout_ms) override {
    addrinfo hints{};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    addrinfo* found = nullptr;
    std::string host = at.host;
    if (host.starts_with('[')) host = host.substr(1, host.size() - 2);
    auto port = std::to_string(at.port.value_or(80));
    if (::getaddrinfo(host.c_str(), port.c_str(), &hints, &found) != 0 || found == nullptr) {
      return Err(failure("unavailable", "no such host"));
    }
    bool timed_out = false;
    for (auto* a = found; a != nullptr; a = a->ai_next) {
      int fd = ::socket(a->ai_family, a->ai_socktype, a->ai_protocol);
      if (fd < 0) continue;
#ifdef SO_NOSIGPIPE
      int on = 1;
      ::setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
#endif
      int flags = ::fcntl(fd, F_GETFL, 0);
      Io io = flags >= 0 && ::fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0 ? Io::done : Io::failed;
      if (io == Io::done && ::connect(fd, a->ai_addr, a->ai_addrlen) != 0) {
        io = errno == EINPROGRESS ? ready(fd, true, timeout_ms) : Io::failed;
        int error = 0;
        socklen_t length = sizeof error;
        if (io == Io::done && (::getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) != 0 || error != 0)) {
          io = Io::failed;
        }
      }
      if (io == Io::done) {
        ::freeaddrinfo(found);
        return std::unique_ptr<Stream>(std::make_unique<SocketStream>(fd));
      }
      timed_out = timed_out || io == Io::timed_out;
      ::close(fd);
    }
    ::freeaddrinfo(found);
    if (timed_out)
      return Err(failure("unavailable", "timed out connecting, after " + std::to_string(timeout_ms) + " ms"));
    return Err(failure("unavailable", "cannot connect"));
  }
};

std::string lowered(std::string_view s) {
  std::string out(s);
  for (auto& c : out) c = static_cast<char>(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
  return out;
}

// What a reader holds of an answer at once: one receive, and the head
// lines. A blob's bytes pass through the receive buffer to their reader.
constexpr std::size_t kReceive = 2048;
constexpr std::size_t kMaxHead = 8192;

// A chunked body (RFC 9112 §7.1) decoded as it arrives, its data handed on
// piece by piece, so no more than one receive of it is ever held. It ends
// after the trailer section's empty line, so a kept connection is left at
// the start of the next answer.
class Dechunker {
 public:
  // False once the sink stops the read or the framing is broken.
  bool feed(std::span<const char> in, const std::function<bool(std::span<const char>)>& sink) {
    while (!in.empty()) {
      if (at_ == At::end) {
        overran_ = true;
        return true;
      }
      if (at_ == At::data) {
        auto n = static_cast<std::size_t>(std::min<std::uint64_t>(left_, in.size()));
        if (!sink(in.first(n))) return false;
        in = in.subspan(n);
        left_ -= n;
        if (left_ == 0) at_ = At::data_cr;
        continue;
      }
      char c = in.front();
      in = in.subspan(1);
      if (!step(c)) return false;
    }
    return true;
  }
  [[nodiscard]] bool done() const { return at_ == At::end; }
  // Whether bytes came after the body's end: no answer of this connection.
  [[nodiscard]] bool overran() const { return overran_; }

 private:
  enum class At : std::uint8_t { size, extension, size_lf, data, data_cr, data_lf, trailer, field, trailer_lf, end };

  bool step(char c) {
    switch (at_) {
      case At::size: {
        int digit = c >= '0' && c <= '9'   ? c - '0'
                    : c >= 'a' && c <= 'f' ? c - 'a' + 10
                    : c >= 'A' && c <= 'F' ? c - 'A' + 10
                                           : -1;
        if (digit >= 0) {
          left_ = left_ * 16 + static_cast<std::uint64_t>(digit);
          return true;
        }
        if (c == ';')
          at_ = At::extension;
        else if (c == '\r')
          at_ = At::size_lf;
        else if (c == '\n')
          sized();
        else
          return false;
        return true;
      }
      case At::extension:
        if (c == '\n') sized();
        return true;
      case At::size_lf:
        if (c != '\n') return false;
        sized();
        return true;
      case At::data_cr: at_ = At::data_lf; return c == '\r';
      case At::data_lf: at_ = At::size; return c == '\n';
      case At::trailer:
        if (c == '\r') {
          at_ = At::trailer_lf;
        } else if (c == '\n') {
          at_ = At::end;
        } else {
          at_ = At::field;
        }
        return true;
      case At::field:
        if (c == '\n') at_ = At::trailer;
        return true;
      case At::trailer_lf:
        if (c != '\n') return false;
        at_ = At::end;
        return true;
      case At::data:
      case At::end: return true;
    }
    return false;
  }
  void sized() { at_ = left_ == 0 ? At::trailer : At::data; }

  At at_ = At::size;
  std::uint64_t left_ = 0;
  bool overran_ = false;
};

std::optional<std::uint64_t> header_number(std::string_view head, std::string_view name) {
  auto at = head.find(name);
  if (at == std::string_view::npos) return std::nullopt;
  auto value = head.substr(at + name.size());
  while (!value.empty() && value.front() == ' ') value.remove_prefix(1);
  std::uint64_t n = 0;
  auto [end, ec] = std::from_chars(value.data(), value.data() + value.size(), n);
  if (ec != std::errc{}) return std::nullopt;
  return n;
}

// A `Date` value, lowered: an IMF-fixdate (RFC 9110 §5.6.7),
// `sun, 06 nov 1994 08:49:37 gmt`, as milliseconds since the epoch.
std::optional<std::int64_t> imf_date(std::string_view value) {
  auto comma = value.find(", ");
  if (comma == std::string_view::npos) return std::nullopt;
  auto v = value.substr(comma + 2);
  if (v.size() < 24 || v[2] != ' ' || v[6] != ' ' || v[11] != ' ' || v[14] != ':' || v[17] != ':' ||
      v.substr(20, 4) != " gmt") {
    return std::nullopt;
  }
  auto number = [&](std::size_t at, std::size_t n) -> std::optional<std::int64_t> {
    std::int64_t x = 0;
    auto [end, ec] = std::from_chars(v.data() + at, v.data() + at + n, x);
    if (ec != std::errc{} || end != v.data() + at + n) return std::nullopt;
    return x;
  };
  constexpr std::string_view kMonths = "janfebmaraprmayjunjulaugsepoctnovdec";
  auto month = kMonths.find(v.substr(3, 3));
  auto d = number(0, 2), y = number(7, 4), h = number(12, 2), mi = number(15, 2), s = number(18, 2);
  if (month == std::string_view::npos || month % 3 != 0 || !d || !y || !h || !mi || !s) return std::nullopt;
  // Days from a civil date (Hinnant's algorithm), as TickClock reads them back.
  auto m = static_cast<std::int64_t>(month / 3 + 1);
  auto year = *y - (m <= 2 ? 1 : 0);
  auto era = year / 400;
  auto yoe = year - era * 400;
  auto doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + *d - 1;
  auto doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  auto days = era * 146097 + doe - 719468;
  return (((days * 24 + *h) * 60 + *mi) * 60 + *s) * 1000;
}

// What a read left of its connection: whether a byte of the answer came,
// whether the connection stands at the start of the next answer, whether
// a wait ran out, and the hub's clock if the answer gave it.
struct Left {
  bool answered = false;
  bool reusable = false;
  bool timed_out = false;
  std::optional<std::int64_t> date_ms;
};

Failure lost(std::string_view route, Io io, Left& left, std::string_view closed, std::uint32_t waited_ms) {
  if (io == Io::timed_out) {
    left.timed_out = true;
    return broken(route, "timed out waiting for the answer, after " + std::to_string(waited_ms) + " ms");
  }
  return broken(route, io == Io::closed ? closed : "receive failed");
}

// Reads the answer on `stream`, its body handed to `sink` as it arrives,
// waiting at most `first_ms` for its first byte and `idle_ms` for each
// after. An answer is delimited by its framing; one with
// neither a length nor chunking has no body when its status allows none,
// and otherwise ends with the connection.
Result<AnswerHead, Failure> read_answer(Stream& stream, std::string_view route, std::uint32_t first_ms,
                                        std::uint32_t idle_ms, const BodySink& sink, Left& left) {
  std::array<char, kReceive> buffer{};
  std::string head;
  std::size_t head_end = std::string::npos;
  while (head_end == std::string::npos) {
    auto wait = left.answered ? idle_ms : first_ms;
    auto got = stream.receive(buffer, wait);
    if (got.io != Io::done) return Err(lost(route, got.io, left, "no answer", wait));
    left.answered = true;
    head.append(buffer.data(), got.length);
    head_end = head.find("\r\n\r\n");
    if (head_end == std::string::npos && head.size() > kMaxHead) return Err(broken(route, "an answer's head too long"));
  }
  if (head.size() < 12) return Err(broken(route, "no answer"));
  AnswerHead answer;
  std::from_chars(head.data() + 9, head.data() + 12, answer.status);
  auto lines = lowered(std::string_view(head).substr(0, head_end));
  if (auto n = header_number(lines, "\r\ncorbits-head-length:")) answer.head_length = static_cast<std::size_t>(*n);
  if (auto at = lines.find("\r\ndate:"); at != std::string::npos) {
    auto value = std::string_view(lines).substr(at + 7);
    value = value.substr(0, value.find("\r\n"));
    while (!value.empty() && value.front() == ' ') value.remove_prefix(1);
    left.date_ms = imf_date(value);
  }
  bool chunked = lines.find("\r\ntransfer-encoding: chunked") != std::string::npos;
  bool closing = lines.find("\r\nconnection: close") != std::string::npos;
  auto length = header_number(lines, "\r\ncontent-length:");
  bool bodiless = (answer.status >= 100 && answer.status < 200) || answer.status == 204 || answer.status == 304;
  if (bodiless && !chunked) length = 0;
  std::string first = head.substr(head_end + 4);
  head.clear();
  head.shrink_to_fit();

  Dechunker dechunker;
  std::uint64_t taken = 0;
  bool stopped = false;
  bool overran = false;
  auto plain = [&](std::span<const char> piece) {
    if (length && piece.size() > *length - taken) {
      overran = true;
      piece = piece.first(static_cast<std::size_t>(*length - taken));
    }
    taken += piece.size();
    return piece.empty() || sink(answer, piece);
  };
  auto deliver = [&](std::span<const char> piece) {
    if (!chunked) return plain(piece);
    return dechunker.feed(piece, [&](std::span<const char> data) { return sink(answer, data); });
  };
  auto complete = [&] { return chunked ? dechunker.done() : length && taken >= *length; };
  if (!first.empty() && !deliver(first)) stopped = true;
  bool ended = false;
  while (!stopped && !complete()) {
    auto got = stream.receive(buffer, idle_ms);
    if (got.io == Io::closed) {
      ended = true;
      break;
    }
    if (got.io != Io::done) return Err(lost(route, got.io, left, "", idle_ms));
    if (!deliver(std::span<const char>(buffer.data(), got.length))) stopped = true;
  }
  if (!stopped && (chunked || length) && !complete()) return Err(broken(route, "the answer ended early"));
  // A sink that stopped early leaves the rest of the body on the
  // connection, and bytes past the end are no answer of it: either way
  // the connection is closed rather than read wrong.
  left.reusable = !stopped && !ended && !closing && !overran && !dechunker.overran() && (chunked || length);
  return answer;
}

// The new event a store takes: the event without its seq.
void write_new_event(json::Writer& w, const Event& e) {
  w.begin_object().key("v").integer(1).key("runId").string(e.run_id()).key("id").string(e.id());
  w.key("at").string(e.at());
  if (auto c = e.causation_id()) w.key("causationId").string(*c);
  w.key("actor").begin_object().key("executorId").string(e.actor().executor_id);
  w.key("lease").integer(e.actor().lease).end_object();
  w.key("kind").string(e.kind()).key("data").value(e.data());
  // An input its node spilled is appended as the node stored it, its
  // values' blobs listed.
  if (auto blobs = e.root().find("blobs")) w.key("blobs").value(*blobs);
  w.end_object();
}

}  // namespace

std::unique_ptr<Dialer> plain_dialer() {
  return std::make_unique<PlainDialer>();
}

Connections::Connections(Endpoint base, ConnectionOptions options, std::unique_ptr<Dialer> dialer)
    : base_(std::move(base)),
      options_(options),
      dialer_(std::move(dialer)),
      slots_(std::max<std::size_t>(1, options.size)) {}

Result<std::shared_ptr<Connections>, Failure> Connections::open(std::string_view endpoint, const EndpointOptions& rule,
                                                                ConnectionOptions options,
                                                                std::unique_ptr<Dialer> dialer) {
  auto base = open_endpoint(endpoint, rule);
  if (!base) return Err(failure(base.error().reason, base.error().message));
  if (!dialer->speaks(base->scheme)) {
    return Err(failure("scheme", "this client cannot speak " + base->scheme + ", only what its dialer speaks"));
  }
  return std::make_shared<Connections>(std::move(*base), options, std::move(dialer));
}

std::optional<std::int64_t> Connections::hub_time_ms() const {
  std::lock_guard guard(lock_);
  return hub_time_ms_;
}

void Connections::heard(std::optional<std::int64_t> date_ms) {
  if (!date_ms) return;
  std::lock_guard guard(lock_);
  hub_time_ms_ = date_ms;
}

Connections::Borrowed::Borrowed(Connections& pool, bool held, bool fresh) : pool_(pool), held_(held) {
  std::unique_lock guard(pool.lock_);
  auto most_held = std::max<std::size_t>(1, pool.slots_.size() - 1);
  // An open connection first, so calls in turn stay on one; a call that
  // dials anew takes a closed one first, leaving the open ones open.
  auto pick = [&] {
    auto preferred = std::find_if(pool.slots_.begin(), pool.slots_.end(),
                                  [&](const Slot& s) { return !s.busy && (s.stream == nullptr) == fresh; });
    if (preferred != pool.slots_.end()) return preferred;
    return std::find_if(pool.slots_.begin(), pool.slots_.end(), [](const Slot& s) { return !s.busy; });
  };
  pool.freed_.wait(guard, [&] { return (!held || pool.held_ < most_held) && pick() != pool.slots_.end(); });
  auto slot = pick();
  slot->busy = true;
  slot_ = static_cast<std::size_t>(slot - pool.slots_.begin());
  if (held) ++pool.held_;
}

Connections::Borrowed::~Borrowed() {
  {
    std::lock_guard guard(pool_.lock_);
    pool_.slots_[slot_].busy = false;
    if (held_) --pool_.held_;
  }
  pool_.freed_.notify_all();
}

// The slot is this call's alone while it is busy, so its stream is used
// without the lock.
Stream* Connections::Borrowed::stream() const {
  return pool_.slots_[slot_].stream.get();
}

Result<Stream*, Failure> Connections::Borrowed::dial() {
  close();
  auto made = pool_.dialer_->dial(pool_.base_, pool_.options_.timeouts.connect_ms);
  if (!made) return Err(std::move(made).error());
  pool_.slots_[slot_].stream = std::move(*made);
  return stream();
}

void Connections::Borrowed::close() {
  pool_.slots_[slot_].stream.reset();
}

Hub::Hub(std::shared_ptr<Connections> connections, std::string token)
    : connections_(std::move(connections)), token_(std::move(token)) {}

std::string Hub::head(std::string_view method, std::string_view route, std::string_view content_type,
                      std::string_view framing) const {
  const auto& base = connections_->base_;
  std::string_view path = base.path;
  while (path.ends_with('/')) path.remove_suffix(1);
  auto port = std::to_string(base.port.value_or(80));
  return std::string(method) + " " + std::string(path) + std::string(route) + " HTTP/1.1\r\nHost: " + base.host + ":" +
         port + "\r\nAuthorization: Bearer " + token_ + "\r\nContent-Type: " + std::string(content_type) + "\r\n" +
         std::string(framing) + "\r\n\r\n";
}

Result<AnswerHead, Failure> Hub::call(const Call& call, const BodySink& sink) const {
  auto route = call.route;
  auto held_ms = call.held_ms;
  auto framing = "Content-Length: " + std::to_string(call.body.size() + call.bytes.size());
  if (!call.bytes.empty()) framing += "\r\ncorbits-head-length: " + std::to_string(call.body.size());
  auto head = this->head(call.method, route, call.content_type, framing);
  const auto& timeouts = connections_->options_.timeouts;
  Connections::Borrowed connection(*connections_, held_ms > 0, false);
  // A kept connection the hub closed while it idled fails at the send or
  // before the first byte of the answer, and the hub took no call from it:
  // the call is made once more on a new connection. A new connection that
  // fails so is the hub's answer, and so is a wait that ran out: the hub may
  // be working on the call, and would be made to wait as long again.
  for (int attempt = 0;; ++attempt) {
    bool kept = connection.stream() != nullptr;
    if (!kept) {
      auto made = connection.dial();
      if (!made) return Err(broken(route, made.error().message));
    }
    // The head and the body go out apart, so a body of raw bytes is sent
    // from where it lies, never copied beside the head.
    Left left;
    auto sent = connection.stream()->send(head, timeouts.send_ms);
    if (sent == Io::done) sent = connection.stream()->send(call.body, timeouts.send_ms);
    if (sent == Io::done) sent = connection.stream()->send(call.bytes, timeouts.send_ms);
    left.timed_out = sent == Io::timed_out;
    Result<AnswerHead, Failure> answer = Err(broken(route, left.timed_out ? "timed out sending" : "send failed"));
    if (sent == Io::done) {
      answer = read_answer(*connection.stream(), route, timeouts.receive_ms + held_ms, timeouts.receive_ms, sink, left);
    }
    connections_->heard(left.date_ms);
    if (!answer || !left.reusable) connection.close();
    if (answer || left.answered || left.timed_out || !kept || attempt > 0) return answer;
  }
}

Result<Response, Failure> Hub::send_chunked(std::string_view method, std::string_view route,
                                            std::string_view content_type, const BodySource& source) const {
  auto head = this->head(method, route, content_type, "Transfer-Encoding: chunked");
  const auto& timeouts = connections_->options_.timeouts;
  Connections::Borrowed connection(*connections_, true, true);
  auto made = connection.dial();
  if (!made) return Err(broken(route, made.error().message));
  Stream& stream = **made;
  auto sent = stream.send(head, timeouts.send_ms);
  while (sent == Io::done) {
    auto piece = source();
    // Abandoned: the connection closes with the body unended, and the hub
    // keeps nothing of it.
    if (!piece) {
      connection.close();
      return Err(broken(route, "the body was abandoned"));
    }
    std::array<char, 20> size{};
    auto [end, ec] = std::to_chars(size.data(), size.data() + size.size(), piece->size(), 16);
    std::string_view line(size.data(), static_cast<std::size_t>(end - size.data()));
    std::string_view data(piece->data(), piece->size());
    for (auto part : {line, std::string_view("\r\n"), data, std::string_view("\r\n")}) {
      if (sent == Io::done) sent = stream.send(part, timeouts.send_ms);
    }
    if (piece->empty()) break;
  }
  Response response;
  auto take = [&](const AnswerHead&, std::span<const char> piece) {
    response.body.append(piece.data(), piece.size());
    return true;
  };
  Left left;
  Result<AnswerHead, Failure> answer = Err(broken(route, sent == Io::timed_out ? "timed out sending" : "send failed"));
  if (sent == Io::done) answer = read_answer(stream, route, timeouts.receive_ms, timeouts.receive_ms, take, left);
  connections_->heard(left.date_ms);
  if (!answer || !left.reusable) connection.close();
  if (!answer) return Err(std::move(answer).error());
  response.status = answer->status;
  return response;
}

Result<Response, Failure> Hub::collect(const Call& call) const {
  Response response;
  auto read = this->call(call, [&](const AnswerHead&, std::span<const char> piece) {
    response.body.append(piece.data(), piece.size());
    return true;
  });
  if (!read) return Err(std::move(read).error());
  response.status = read->status;
  return response;
}

Result<Response, Failure> Hub::post(std::string_view route, std::string_view body, std::uint32_t held_ms) const {
  return collect(
      {.method = "POST", .route = route, .content_type = "application/json", .body = body, .held_ms = held_ms});
}

Result<Response, Failure> Hub::send(std::string_view method, std::string_view route, std::string_view content_type,
                                    std::string_view body) const {
  return collect({.method = method, .route = route, .content_type = content_type, .body = body});
}

Result<Response, Failure> Hub::post_bytes(std::string_view route, std::string_view head, std::string_view bytes) const {
  return collect({.method = "POST", .route = route, .content_type = "application/json", .body = head, .bytes = bytes});
}

Result<AnswerHead, Failure> Hub::stream(std::string_view route, std::string_view body, const BodySink& sink) const {
  return call({.method = "POST", .route = route, .content_type = "application/json", .body = body}, sink);
}

namespace {

constexpr std::string_view kGetBlob = "/ports/blobs/get";

// A `blobs.get`: its answer's head read apart, and the content's bytes given
// to `take` as they come; false from it says they are more than were asked
// for. The content's whole size, or none for a blob the run does not hold.
Result<std::optional<std::uint64_t>, Failure> get_bytes(const Hub& hub, std::string_view body,
                                                        const std::function<bool(std::span<const char>)>& take) {
  // The head is `{ size }`: a few dozen bytes, so more is a broken answer.
  constexpr std::size_t kMostHead = 128;
  std::string head, refusal;
  bool overran = false;
  auto read = hub.stream(kGetBlob, body, [&](const AnswerHead& answer, std::span<const char> piece) {
    if (answer.status != 200) {
      refusal.append(piece.data(), std::min(piece.size(), 512 - std::min<std::size_t>(512, refusal.size())));
      return true;
    }
    auto head_length = answer.head_length.value_or(0);
    if (head_length > kMostHead) return !(overran = true);
    auto more = std::min(head_length - head.size(), piece.size());
    head.append(piece.data(), more);
    piece = piece.subspan(more);
    overran = !piece.empty() && !take(piece);
    return !overran;
  });
  if (!read) return Err(std::move(read).error());
  if (read->status == 404 && refusal.find("no such blob") != std::string::npos) return std::optional<std::uint64_t>();
  if (read->status != 200) return Err(broken(kGetBlob, "status " + std::to_string(read->status) + ": " + refusal));
  if (overran) return Err(broken(kGetBlob, "the answer holds more than was asked for"));
  if (!read->head_length || head.size() != *read->head_length) {
    return Err(broken(kGetBlob, "an answer without its head"));
  }
  auto parsed = json::parse_shared(std::move(head));
  auto size = parsed ? parsed->value().find("size") : std::nullopt;
  auto bytes = size ? json::safe_integer(*size) : std::nullopt;
  if (!bytes || *bytes < 0) return Err(broken(kGetBlob, "a head without the content's size"));
  return std::optional(static_cast<std::uint64_t>(*bytes));
}

}  // namespace

Result<PutBlob, Failure> HttpBlobStore::put(std::string_view run_id, std::string_view content) {
  constexpr std::string_view kRoute = "/ports/blobs/put";
  std::string head;
  json::Writer w(head);
  w.begin_object().key("runId").string(run_id);
  w.key("size").integer(static_cast<std::int64_t>(content.size())).end_object();
  auto answer = hub_.post_bytes(kRoute, head, content);
  if (!answer) return Err(std::move(answer).error());
  if (answer->status != 200) {
    return Err(broken(kRoute, "status " + std::to_string(answer->status) + ": " + answer->body.substr(0, 512)));
  }
  auto put = json::parse_shared(std::move(answer->body));
  auto blob = put ? put->value().find_string("blob") : std::nullopt;
  if (!blob) return Err(broken(kRoute, "an answer without the blob's name"));
  return PutBlob{std::string(*blob), content.size()};
}

Result<BlobPart, Failure> HttpBlobStore::get(std::string_view run_id, std::string_view blob, std::uint64_t offset,
                                             std::span<std::uint8_t> into) {
  std::string body;
  json::Writer w(body);
  w.begin_object().key("runId").string(run_id).key("blob").string(blob).key("range").begin_object();
  w.key("offset").integer(static_cast<std::int64_t>(offset));
  w.key("length").integer(static_cast<std::int64_t>(into.size())).end_object().end_object();
  std::size_t wrote = 0;
  auto size = get_bytes(hub_, body, [&](std::span<const char> piece) {
    if (piece.size() > into.size() - wrote) return false;
    std::memcpy(into.data() + wrote, piece.data(), piece.size());
    wrote += piece.size();
    return true;
  });
  if (!size) return Err(std::move(size).error());
  if (!*size) return Err(failure("absent", "run " + std::string(run_id) + " does not hold blob " + std::string(blob)));
  return BlobPart{**size, wrote};
}

Result<std::optional<std::string>, Failure> HttpBlobStore::stored(std::string_view run_id, std::string_view blob) {
  std::string body, bytes;
  json::Writer w(body);
  w.begin_object().key("runId").string(run_id).key("blob").string(blob).key("stored").boolean(true).end_object();
  auto size = get_bytes(hub_, body, [&](std::span<const char> piece) {
    if (piece.size() > kSaltBytes + kMaxBlobBytes - bytes.size()) return false;
    bytes.append(piece.data(), piece.size());
    return true;
  });
  if (!size) return Err(std::move(size).error());
  if (!*size) return std::optional<std::string>();
  return std::optional(std::move(bytes));
}

Result<std::vector<std::optional<std::uint64_t>>, Failure> stat_blobs(const Hub& hub, std::string_view run_id,
                                                                      std::span<const std::string> blobs) {
  constexpr std::string_view kRoute = "/ports/blobs/stat";
  std::string body;
  json::Writer w(body);
  w.begin_object().key("runId").string(run_id).key("ids").begin_array();
  for (const auto& blob : blobs) w.string(blob);
  w.end_array().end_object();
  auto answer = hub.post(kRoute, body);
  if (!answer) return Err(std::move(answer).error());
  if (answer->status != 200) return Err(broken(kRoute, "status " + std::to_string(answer->status)));
  auto list = json::parse_shared(std::move(answer->body));
  if (!list || !list->value().is_array()) return Err(broken(kRoute, "not a JSON array"));
  std::vector<std::optional<std::uint64_t>> sizes;
  for (auto item : list->value().items()) {
    auto n = item.is_null() ? std::nullopt : json::safe_integer(item);
    sizes.push_back(n && *n >= 0 ? std::optional<std::uint64_t>(static_cast<std::uint64_t>(*n)) : std::nullopt);
  }
  if (sizes.size() != blobs.size()) return Err(broken(kRoute, "an answer of another length than asked"));
  return sizes;
}

Result<Appended, AppendError> HttpLogStore::append(const AppendRequest& request) {
  std::string body;
  json::Writer w(body);
  w.begin_object().key("runId").string(request.run_id);
  if (request.expected_seq) w.key("expectedSeq").integer(*request.expected_seq);
  w.key("lease").integer(request.lease).key("events").begin_array();
  for (const auto& e : request.events) write_new_event(w, e);
  w.end_array().end_object();
  auto answer = hub_.post("/ports/log-store/append", body);
  if (!answer || answer->status != 200) return Err(AppendError::unavailable);
  auto result = json::parse_shared(std::move(answer->body));
  if (!result) return Err(AppendError::unavailable);
  auto v = result->value();
  if (auto ok = v.find("ok"); ok && ok->is_bool() && ok->boolean()) {
    auto owed = v.find("owed");
    return Appended{json::safe_integer(*v.find("head")).value_or(0), owed && owed->is_bool() && owed->boolean()};
  }
  auto error = v.find_string("error").value_or("");
  if (error == "LeaseLost") return Err(AppendError::lease_lost);
  if (error == "SequenceConflict") return Err(AppendError::sequence_conflict);
  if (error == "DuplicateEvent") return Err(AppendError::duplicate_event);
  return Err(AppendError::unavailable);
}

Result<std::vector<Event>, Failure> HttpLogStore::read(std::string_view run_id, std::int64_t from_seq) {
  std::string body;
  json::Writer(body).begin_object().key("runId").string(run_id).key("fromSeq").integer(from_seq).end_object();
  auto answer = hub_.post("/ports/log-store/read", body);
  if (!answer) return Err(std::move(answer).error());
  if (answer->status != 200) return Err(broken("/ports/log-store/read", "status " + std::to_string(answer->status)));
  auto list = json::parse_shared(std::move(answer->body));
  if (!list) return Err(broken("/ports/log-store/read", "not JSON"));
  std::vector<Event> events;
  for (auto item : list->value().items()) {
    auto e = parse_event(list->at(item));
    if (!e) return Err(failure("unsupported-format", "the hub served an event this executor cannot read"));
    events.push_back(std::move(*e));
  }
  return events;
}

Acquired HttpLease::acquire(std::string_view run_id, std::string_view executor_id, std::uint32_t ttl_ms) {
  std::string body;
  json::Writer(body)
      .begin_object()
      .key("runId")
      .string(run_id)
      .key("executorId")
      .string(executor_id)
      .key("ttlMs")
      .integer(ttl_ms)
      .end_object();
  auto answer = hub_.post("/ports/lease/acquire", body);
  // A hub that cannot be reached holds the run for all this executor can do.
  if (!answer || answer->status != 200) return HeldBy{"(unreachable)"};
  auto result = json::parse_shared(std::move(answer->body));
  if (!result) return HeldBy{"(unreachable)"};
  auto v = result->value();
  if (auto lease = v.find("lease")) return Granted{json::safe_integer(*lease).value_or(0)};
  if (v.find("retired")) return Retired{};
  return HeldBy{std::string(v.find_string("heldBy").value_or(""))};
}

Renewal HttpLease::renew(std::string_view run_id, std::int64_t lease, std::uint32_t ttl_ms) {
  std::string body;
  json::Writer(body)
      .begin_object()
      .key("runId")
      .string(run_id)
      .key("lease")
      .integer(lease)
      .key("ttlMs")
      .integer(ttl_ms)
      .end_object();
  auto answer = hub_.post("/ports/lease/renew", body);
  // Only the hub's own word says the lease is another's.
  if (!answer || answer->status != 200) return Renewal::unconfirmed;
  // The answer's document outlives the values read from it.
  auto result = json::parse_shared(std::move(answer->body));
  auto ok = result ? result->value().find("ok") : std::nullopt;
  if (!ok || !ok->is_bool()) return Renewal::unconfirmed;
  return ok->boolean() ? Renewal::renewed : Renewal::lost;
}

bool HttpLease::release(std::string_view run_id, std::int64_t lease, bool unfinished) {
  std::string body;
  json::Writer w(body);
  w.begin_object().key("runId").string(run_id).key("lease").integer(lease);
  if (unfinished) w.key("unfinished").boolean(true);
  w.end_object();
  auto answer = hub_.post("/ports/lease/release", body);
  return answer && answer->status >= 200 && answer->status < 300;
}

Result<std::vector<json::Shared>, Failure> HttpInbox::pull(std::string_view run_id, std::size_t max) {
  std::string body;
  json::Writer(body).begin_object().key("runId").string(run_id).key("max").integer(max).end_object();
  auto answer = hub_.post("/ports/inbox/pull", body);
  if (!answer) return Err(std::move(answer).error());
  if (answer->status != 200) return Err(broken("/ports/inbox/pull", "status " + std::to_string(answer->status)));
  auto list = json::parse_shared(std::move(answer->body));
  if (!list) return Err(broken("/ports/inbox/pull", "not JSON"));
  std::vector<json::Shared> inputs;
  for (auto item : list->value().items()) inputs.push_back(list->at(item));
  return inputs;
}

void HttpInbox::ack(std::string_view run_id, std::span<const std::string> input_ids) {
  std::string body;
  json::Writer w(body);
  w.begin_object().key("runId").string(run_id).key("inputIds").begin_array();
  for (const auto& id : input_ids) w.string(id);
  w.end_array().end_object();
  // An ack lost is an input delivered again, which the log already holds.
  (void)hub_.post("/ports/inbox/ack", body);
}

namespace {

Result<json::Shared, WorkFailure> work(const Hub& hub, std::string_view route, const std::string& body,
                                       std::uint32_t held_ms = 0) {
  auto answer = hub.post(route, body, held_ms);
  if (!answer) return Err(WorkFailure{WorkError::unavailable, std::move(answer).error().message});
  auto status = answer->status;
  if (status < 200 || status >= 300) {
    bool refused = status >= 400 && status < 500 && status != 408 && status != 429;
    return Err(WorkFailure{refused ? WorkError::refused : WorkError::unavailable,
                           std::string(route) + " answered " + std::to_string(status) + ": " + answer->body});
  }
  auto result = json::parse_shared(std::move(answer->body));
  if (!result) return Err(WorkFailure{WorkError::unavailable, std::string(route) + " answered no JSON"});
  return std::move(*result);
}

}  // namespace

Result<std::string, WorkFailure> identity(const Hub& hub) {
  auto answer = work(hub, "/work/identity", "{}");
  if (!answer) return Err(std::move(answer).error());
  auto executor = answer->value().find_string("executorId");
  if (!executor) return Err(WorkFailure{WorkError::unavailable, "/work/identity answered no executorId"});
  return std::string(*executor);
}

Result<std::vector<std::string>, WorkFailure> claim(const Hub& hub, std::size_t max, const Directors& directors,
                                                    std::uint32_t wait_ms) {
  std::string body;
  json::Writer w(body);
  w.begin_object().key("max").integer(static_cast<std::int64_t>(max));
  if (wait_ms > 0) w.key("waitMs").integer(wait_ms);
  w.key("directors").begin_array();
  for (const auto* d : directors.current()) {
    w.begin_object().key("ref").string(d->ref()).key("hash").string(d->hash()).end_object();
  }
  w.end_array().key("format").integer(kFormat).end_object();
  auto answer = work(hub, "/work/claim", body, wait_ms);
  if (!answer) return Err(std::move(answer).error());
  auto ids = answer->value().find("runIds");
  if (!ids || !ids->is_array()) return Err(WorkFailure{WorkError::unavailable, "/work/claim answered no runIds"});
  std::vector<std::string> run_ids;
  for (auto id : ids->items()) run_ids.emplace_back(id.string());
  return run_ids;
}

}  // namespace corbits::http
