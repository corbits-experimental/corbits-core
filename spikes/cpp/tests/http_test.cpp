// The hub client's network behaviour against small servers on loopback:
// every wait bounded (a server that never answers, one that stalls in a
// body, a connect nobody answers), a held claim waiting past the receive
// timeout, calls of two credentials on one connection, held calls leaving
// a connection to the others, the hub's clock from its answers, and an
// endpoint refused as a value.
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "corbits/demo/weather.hpp"
#include "harness.hpp"
#include "http.hpp"

using namespace corbits;
using Steady = std::chrono::steady_clock;

namespace {

struct Request {
  std::string route;
  std::string authorization;
};

// What a server does with a request on a connection: answers it (or not),
// and says whether to read the next one.
using Handler = std::function<bool(int fd, const Request& request, int nth)>;

void write_all(int fd, std::string_view data) {
  while (!data.empty()) {
    auto n = ::send(fd, data.data(), data.size(), 0);
    if (n <= 0) return;
    data.remove_prefix(static_cast<std::size_t>(n));
  }
}

std::string answer(std::string_view body, std::string_view extra = "") {
  return "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) +
         "\r\n" + std::string(extra) + "\r\n" + std::string(body);
}

// A server on 127.0.0.1, a thread per connection; it counts connections
// and records every request it reads.
class Server {
 public:
  explicit Server(Handler handler) : handler_(std::move(handler)) {
    listener_ = ::socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in at{};
    at.sin_family = AF_INET;
    at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    ::bind(listener_, reinterpret_cast<sockaddr*>(&at), sizeof at);
    ::listen(listener_, 16);
    socklen_t length = sizeof at;
    ::getsockname(listener_, reinterpret_cast<sockaddr*>(&at), &length);
    port_ = ntohs(at.sin_port);
    accepting_ = std::thread([this] { accept_all(); });
  }
  Server(const Server&) = delete;
  Server& operator=(const Server&) = delete;
  ~Server() {
    stop_ = true;
    accepting_.join();
    for (auto& t : serving_) t.join();
    ::close(listener_);
  }

  [[nodiscard]] std::string endpoint() const { return "http://127.0.0.1:" + std::to_string(port_); }
  [[nodiscard]] int connections() const { return connections_; }
  [[nodiscard]] std::vector<Request> requests() const {
    std::lock_guard guard(lock_);
    return requests_;
  }

 private:
  void accept_all() {
    while (!stop_) {
      pollfd p{listener_, POLLIN, 0};
      if (::poll(&p, 1, 20) <= 0) continue;
      int fd = ::accept(listener_, nullptr, nullptr);
      if (fd < 0) continue;
      ++connections_;
      serving_.emplace_back([this, fd] { serve(fd); });
    }
  }

  void serve(int fd) {
    std::string held;
    char buffer[2048];
    for (int nth = 0; !stop_;) {
      auto end = held.find("\r\n\r\n");
      if (end == std::string::npos) {
        pollfd p{fd, POLLIN, 0};
        if (::poll(&p, 1, 20) <= 0) continue;
        auto got = ::recv(fd, buffer, sizeof buffer, 0);
        if (got <= 0) break;
        held.append(buffer, static_cast<std::size_t>(got));
        continue;
      }
      auto head = held.substr(0, end);
      Request request;
      request.route = head.substr(head.find(' ') + 1, head.find(" HTTP/") - head.find(' ') - 1);
      auto auth = head.find("Authorization: Bearer ");
      if (auth != std::string::npos)
        request.authorization = head.substr(auth + 22, head.find("\r\n", auth) - auth - 22);
      auto length = head.find("Content-Length: ");
      std::size_t body = length == std::string::npos ? 0 : std::stoul(head.substr(length + 16));
      while (held.size() < end + 4 + body) {
        auto got = ::recv(fd, buffer, sizeof buffer, 0);
        if (got <= 0) break;
        held.append(buffer, static_cast<std::size_t>(got));
      }
      held.erase(0, end + 4 + body);
      {
        std::lock_guard guard(lock_);
        requests_.push_back(request);
      }
      if (!handler_(fd, request, nth++)) break;
    }
    ::close(fd);
  }

  Handler handler_;
  int listener_ = -1;
  std::uint16_t port_ = 0;
  std::atomic<bool> stop_{false};
  std::atomic<int> connections_{0};
  std::thread accepting_;
  std::vector<std::thread> serving_;
  mutable std::mutex lock_;
  std::vector<Request> requests_;
};

std::shared_ptr<http::Connections> connect(const std::string& endpoint, http::Timeouts timeouts, std::size_t size = 2) {
  return *http::Connections::open(endpoint, {}, {.timeouts = timeouts, .size = size});
}

long ms_since(Steady::time_point began) {
  return static_cast<long>(std::chrono::duration_cast<std::chrono::milliseconds>(Steady::now() - began).count());
}

constexpr http::Timeouts kQuick{.connect_ms = 300, .send_ms = 300, .receive_ms = 300};

}  // namespace

int main() {
  test::Suite suite("http");

  {
    // Answers the first call, then never answers again.
    Server server([](int fd, const Request&, int nth) {
      if (nth == 0) write_all(fd, answer("{}"));
      return true;
    });
    auto connections = connect(server.endpoint(), kQuick);
    http::Hub hub(connections, "token-a");
    auto first = hub.post("/ports/inbox/pull", "{}");
    auto began = Steady::now();
    auto second = hub.post("/ports/inbox/pull", "{}");
    auto took = ms_since(began);
    suite.check(first && first->status == 200, "a server that answers once answers the first call");
    suite.check(!second && second.error().message.find("timed out") != std::string::npos,
                "a call the server never answers fails as timed out",
                second ? "it was answered" : second.error().message);
    suite.check(took >= 250 && took < 2000, "within the receive timeout", std::to_string(took) + " ms");
    suite.check(server.connections() == 1 && server.requests().size() == 2,
                "a timed-out call is not sent again on a new connection",
                std::to_string(server.connections()) + " connections");
  }

  {
    // Half of a body, then nothing.
    Server server([](int fd, const Request&, int) {
      write_all(fd, "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n0123456789");
      return true;
    });
    http::Hub hub(connect(server.endpoint(), kQuick), "token-a");
    auto began = Steady::now();
    auto stalled = hub.post("/ports/log-store/read", "{}");
    auto took = ms_since(began);
    suite.check(!stalled && stalled.error().message.find("timed out") != std::string::npos,
                "an answer that stalls mid-body fails as timed out",
                stalled ? "it was answered" : stalled.error().message);
    suite.check(took >= 250 && took < 2000, "within the receive timeout", std::to_string(took) + " ms");
  }

  {
    // 127.0.0.2 is no address of macOS's loopback interface, so a SYN to it
    // goes unanswered, a blackhole with no network; Linux owns all of
    // 127/8 and refuses at once, which fails in time too.
    http::Hub hub(connect("http://127.0.0.2:9", kQuick), "token-a");
    auto began = Steady::now();
    auto unanswered = hub.post("/work/identity", "{}");
    auto took = ms_since(began);
    suite.check(!unanswered && took < 2000, "a connect nobody answers fails within the connect timeout",
                std::to_string(took) + " ms: " + (unanswered ? "answered" : unanswered.error().message));
#ifdef __APPLE__
    suite.check(!unanswered && unanswered.error().message.find("timed out connecting") != std::string::npos,
                "and says it timed out", unanswered ? "answered" : unanswered.error().message);
#endif
  }

  {
    // The hub holds a claim 700 ms, past the 300 ms receive timeout.
    Server server([](int fd, const Request&, int) {
      std::this_thread::sleep_for(std::chrono::milliseconds(700));
      write_all(fd, answer(R"({"runIds":[]})"));
      return true;
    });
    http::Hub hub(connect(server.endpoint(), kQuick), "token-a");
    demo::WeatherDirector weather;
    Directors directors({&weather});
    auto held = http::claim(hub, 1, directors, 1000);
    suite.check(held.ok(), "a held claim waits its waitMs past the receive timeout", held ? "" : held.error().message);
    auto unheld = http::claim(hub, 1, directors, 0);
    suite.check(!unheld, "a claim that asked no wait is held to the receive timeout");
  }

  {
    // One connection, two credentials, calls in turn.
    Server server([](int fd, const Request&, int) {
      write_all(fd, answer("{}"));
      return true;
    });
    auto connections = connect(server.endpoint(), kQuick, 1);
    http::Hub executor(connections, "token-executor");
    http::Hub person(connections, "token-person");
    bool ok = executor.post("/ports/lease/renew", "{}") && person.post("/runs/pip/inputs", "{}") &&
              executor.post("/ports/lease/renew", "{}");
    std::vector<std::string> seen;
    for (const auto& r : server.requests()) seen.push_back(r.authorization);
    suite.check(ok && server.connections() == 1, "calls of two credentials share one connection",
                std::to_string(server.connections()) + " connections");
    suite.check(seen == std::vector<std::string>{"token-executor", "token-person", "token-executor"},
                "each call carries its own credential");
  }

  {
    // Claims are held 800 ms; anything else is answered at once.
    Server server([](int fd, const Request& request, int) {
      if (request.route == "/work/claim") std::this_thread::sleep_for(std::chrono::milliseconds(800));
      write_all(fd, answer(request.route == "/work/claim" ? R"({"runIds":[]})" : "{}"));
      return true;
    });
    auto connections = connect(server.endpoint(), {.connect_ms = 1000, .send_ms = 1000, .receive_ms = 1000});
    http::Hub hub(connections, "token-a");
    demo::WeatherDirector weather;
    Directors directors({&weather});
    std::thread first([&] { (void)http::claim(hub, 1, directors, 800); });
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    std::thread second([&] { (void)http::claim(hub, 1, directors, 800); });
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    auto began = Steady::now();
    bool ok = true;
    for (int i = 0; i < 3; ++i) ok = ok && hub.post("/ports/lease/renew", "{}").ok();
    auto took = ms_since(began);
    first.join();
    second.join();
    suite.check(ok && took < 400, "two held claims leave the other connection to the calls between them",
                std::to_string(took) + " ms for three calls");
    suite.check(server.connections() == 2, "on two connections", std::to_string(server.connections()));
  }

  {
    Server server([](int fd, const Request&, int) {
      write_all(fd, answer("{}", "Date: Sun, 06 Nov 1994 08:49:37 GMT\r\n"));
      return true;
    });
    auto connections = connect(server.endpoint(), kQuick);
    suite.check(!connections->hub_time_ms(), "no hub time before an answer");
    (void)http::Hub(connections, "token-a").post("/work/identity", "{}");
    auto time = connections->hub_time_ms();
    suite.check(time == 784111777000, "the hub's time is its answer's Date", time ? std::to_string(*time) : "none");
  }

  {
    auto refused = [&](std::string_view endpoint, std::string_view code) {
      auto opened = http::Connections::open(endpoint, {});
      suite.check(!opened && opened.error().code == code, endpoint,
                  opened ? "opened" : opened.error().code.value_or("") + ": " + opened.error().message);
    };
    refused("ftp://127.0.0.1", "scheme");
    refused("http://192.168.0.1", "not-loopback");
    refused("not an endpoint", "not-an-endpoint");
    refused("https://hub.example.com", "scheme");
    refused("wss://hub.example.com", "scheme");
    suite.check(http::Connections::open("http://192.168.0.1", {.insecure = true}).ok(),
                "plain http off loopback opens when told insecure");
  }

  return suite.finish();
}
