// A worker: claims weather runs from a hub and drives each to its end
// through the hub's log store, lease and inbox (level 5, driven by
// check/interop.ts).
//
//   HUB_TOKEN=... corbits_worker --hub URL [--serves REF]... [--max N] [--wait MS] [--poll MS]
//                             [--lease-ttl MS] [--runs N] [--model hang] [--insecure]
//                             [--connect-timeout MS] [--send-timeout MS] [--receive-timeout MS]
//
// The token comes from HUB_TOKEN only, and the hub's URL from --hub or
// HUB_URL; HUB_INSECURE=1 is --insecure. It serves the weather agent under
// each --serves ref (`weather` when none is given), holds at most --max
// runs at once (1), and acts as the executor id the hub's identity answer
// names. Holding no run, it claims with `waitMs` --wait (5000), so the hub
// answers as soon as there is a run to offer; while it drives runs and has
// room for more, it claims without waiting every --poll milliseconds (200),
// since one thread drives them all and a held claim would stall them. With
// --runs N it exits after N runs have returned; without, it works until
// killed. --connect-timeout, --send-timeout and --receive-timeout bound
// each wait on the network (http::Timeouts' defaults when not given).
//
//   HUB_TOKEN=... corbits_worker --hub URL --read-blob RUN BLOB [--buffer BYTES]
//   HUB_TOKEN=... corbits_worker --hub URL --stat-blob RUN BLOB
//
// --read-blob reads one blob of a run through `blobs.get`, a range of at
// most --buffer bytes (4096) at a time into one buffer, writes the content
// to stdout and says on stderr how many ranges it took; --stat-blob prints
// the blob's size by `blobs.stat`, or `absent`. Neither claims anything.
#include <algorithm>
#include <array>
#include <charconv>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <random>
#include <string>
#include <thread>
#include <vector>

#include "corbits/demo/weather.hpp"
#include "corbits/names.hpp"
#include "corbits/transport.hpp"
#include "host.hpp"
#include "http.hpp"

using namespace corbits;

namespace {

// 64 random bits in hex, drawn once a process: what makes its ids unique
// to it, where a clock set wrong would repeat an earlier process's.
std::string boot_nonce() {
  std::random_device random;
  auto n = (static_cast<std::uint64_t>(random()) << 32) | random();
  std::array<char, 16> hex{};
  auto [end, ec] = std::to_chars(hex.data(), hex.data() + hex.size(), n, 16);
  return {hex.data(), end};
}

struct Options {
  std::string hub;
  std::vector<std::string> serves;
  std::size_t max = 1;
  std::uint64_t poll_ms = 200;
  std::uint32_t wait_ms = 5000;
  std::uint32_t lease_ttl_ms = 30000;
  long runs = 0;
  bool model_hangs = false;
  bool insecure = false;
  http::Timeouts timeouts;
  // --read-blob or --stat-blob: the run and the blob.
  std::string blob_run, blob;
  bool stat_only = false;
  std::size_t buffer = 4096;
};

constexpr const char* kUsage =
    "usage: HUB_TOKEN=... corbits_worker --hub URL [--serves REF]... [--max N] [--wait MS] [--poll MS]\n"
    "                                [--lease-ttl MS] [--runs N] [--model hang] [--insecure]\n"
    "                                [--connect-timeout MS] [--send-timeout MS] [--receive-timeout MS]\n"
    "       HUB_TOKEN=... corbits_worker --hub URL --read-blob RUN BLOB [--buffer BYTES]\n"
    "       HUB_TOKEN=... corbits_worker --hub URL --stat-blob RUN BLOB\n";

// A positive whole number, or 0 for one that is not.
unsigned long positive(const std::string& s) {
  char* end = nullptr;
  auto n = std::strtoul(s.c_str(), &end, 10);
  return end != nullptr && *end == '\0' && !s.empty() ? n : 0;
}

bool parse_args(int argc, char** argv, Options& o) {
  if (const char* url = std::getenv("HUB_URL")) o.hub = url;
  if (const char* insecure = std::getenv("HUB_INSECURE")) o.insecure = std::string_view(insecure) == "1";
  for (int i = 1; i < argc; ++i) {
    std::string_view flag = argv[i];
    if (flag == "--insecure") {
      o.insecure = true;
      continue;
    }
    if (i + 1 >= argc) return false;
    if (flag == "--read-blob" || flag == "--stat-blob") {
      if (i + 2 >= argc) return false;
      o.stat_only = flag == "--stat-blob";
      o.blob_run = argv[++i];
      o.blob = argv[++i];
      continue;
    }
    std::string value = argv[++i];
    if (flag == "--hub") {
      o.hub = value;
    } else if (flag == "--serves") {
      if (auto refusal = name_refusal(value)) {
        std::fprintf(stderr, "--serves: %s\n", refusal->message.c_str());
        return false;
      }
      o.serves.push_back(value);
    } else if (flag == "--max") {
      o.max = positive(value);
      if (o.max == 0) return false;
    } else if (flag == "--poll") {
      o.poll_ms = positive(value);
      if (o.poll_ms == 0) return false;
    } else if (flag == "--wait") {
      o.wait_ms = static_cast<std::uint32_t>(positive(value));
      if (o.wait_ms == 0) return false;
    } else if (flag == "--lease-ttl") {
      o.lease_ttl_ms = static_cast<std::uint32_t>(positive(value));
      if (o.lease_ttl_ms == 0) return false;
    } else if (flag == "--runs") {
      o.runs = static_cast<long>(positive(value));
      if (o.runs == 0) return false;
    } else if (flag == "--connect-timeout" || flag == "--send-timeout" || flag == "--receive-timeout") {
      auto ms = static_cast<std::uint32_t>(positive(value));
      if (ms == 0) return false;
      (flag == "--connect-timeout" ? o.timeouts.connect_ms
       : flag == "--send-timeout"  ? o.timeouts.send_ms
                                   : o.timeouts.receive_ms) = ms;
    } else if (flag == "--buffer") {
      o.buffer = positive(value);
      if (o.buffer == 0) return false;
    } else if (flag == "--model") {
      o.model_hangs = value == "hang";
    } else {
      return false;
    }
  }
  if (o.serves.empty()) o.serves.emplace_back(demo::kWeatherRef);
  return !o.hub.empty();
}

// The blob, range by range through one buffer, to stdout.
int read_blob(const http::Hub& hub, const Options& o) {
  if (o.stat_only) {
    std::vector<std::string> named{o.blob};
    auto sizes = http::stat_blobs(hub, o.blob_run, named);
    if (!sizes) {
      std::fprintf(stderr, "corbits_worker: %s\n", sizes.error().message.c_str());
      return 1;
    }
    auto size = sizes->front();
    std::printf("%s\n", size ? std::to_string(*size).c_str() : "absent");
    return 0;
  }
  http::HttpBlobStore blobs(hub);
  std::vector<std::uint8_t> buffer(o.buffer);
  std::uint64_t offset = 0;
  std::size_t ranges = 0;
  for (;;) {
    auto got = blobs.get(o.blob_run, o.blob, offset, buffer);
    if (!got) {
      std::fprintf(stderr, "corbits_worker: %s %s\n", got.error().code.value_or("").c_str(),
                   got.error().message.c_str());
      return got.error().code == "absent" ? 3 : 1;
    }
    ++ranges;
    std::fwrite(buffer.data(), 1, got->length, stdout);
    offset += got->length;
    if (got->length == 0 || offset >= got->size) {
      std::fflush(stdout);
      std::fprintf(stderr, "blob %s: %llu bytes in %zu ranges of at most %zu\n", o.blob.c_str(),
                   static_cast<unsigned long long>(got->size), ranges, o.buffer);
      return 0;
    }
  }
}

}  // namespace

int main(int argc, char** argv) {
  Options o;
  const char* token = std::getenv("HUB_TOKEN");
  if (!parse_args(argc, argv, o) || token == nullptr || *token == '\0') {
    std::fputs(kUsage, stderr);
    return 2;
  }
  // The credential travels only where it is safe, checked before any
  // request, and only by a scheme this worker speaks: plain http.
  auto connections = http::Connections::open(o.hub, {.insecure = o.insecure}, {.timeouts = o.timeouts});
  if (!connections) {
    std::fprintf(stderr, "corbits_worker: %s\n", connections.error().message.c_str());
    return 2;
  }
  http::Hub hub(std::move(*connections), token);
  if (!o.blob.empty()) return read_blob(hub, o);
  http::HttpLogStore log(hub);
  http::HttpLease lease(hub);
  http::HttpInbox inbox(hub);
  http::HttpBlobStore blobs(hub);
  host::SteadyTicks ticks;
  TickClock clock(ticks, host::wall_ms());
  CountingIds ids("cpp-" + boot_nonce());
  demo::FakePorts ports(clock, o.model_hangs);
  std::vector<std::unique_ptr<demo::WeatherDirector>> agents;
  std::vector<Director*> held;
  for (const auto& ref : o.serves)
    held.push_back(agents.emplace_back(std::make_unique<demo::WeatherDirector>(ref)).get());
  Directors directors(held);
  if (auto problem = directors.problem()) {
    std::fprintf(stderr, "corbits_worker: %s\n", problem->c_str());
    return 2;
  }
  // The id to act as is the one the hub names this token by, asked before
  // any claim.
  std::string executor_id;
  for (;;) {
    auto named = http::identity(hub);
    if (named) {
      executor_id = std::move(*named);
      break;
    }
    std::fprintf(stderr, "corbits_worker: %s\n", named.error().message.c_str());
    if (named.error().error == http::WorkError::refused) return 1;
    std::this_thread::sleep_for(std::chrono::milliseconds(o.poll_ms));
  }
  Executor executor({.executor_id = executor_id,
                     .log = log,
                     .lease = lease,
                     .inbox = inbox,
                     .clock = clock,
                     .ids = ids,
                     .ticks = ticks,
                     .directors = directors,
                     .driven = &ports,
                     .blobs = &blobs,
                     .lease_ttl_ms = o.lease_ttl_ms});

  std::vector<std::pair<std::string, RunHandle>> running;
  long returned = 0;
  auto last_claim = ticks.now_ms() - o.poll_ms;
  while (o.runs == 0 || returned < o.runs) {
    bool idle = running.empty();
    if (running.size() < o.max && (idle || ticks.now_ms() - last_claim >= o.poll_ms)) {
      last_claim = ticks.now_ms();
      auto offered = http::claim(hub, o.max - running.size(), directors, idle ? o.wait_ms : 0);
      if (!offered) {
        std::fprintf(stderr, "corbits_worker: %s\n", offered.error().message.c_str());
        if (offered.error().error == http::WorkError::refused) return 1;
        if (idle) std::this_thread::sleep_for(std::chrono::milliseconds(o.poll_ms));
      } else {
        for (const auto& run_id : *offered) {
          if (auto handle = executor.run(run_id)) running.emplace_back(run_id, *handle);
        }
      }
    }
    bool moved = executor.pump();
    for (auto it = running.begin(); it != running.end();) {
      if (!it->second.done()) {
        ++it;
        continue;
      }
      const auto& r = it->second.result();
      std::fprintf(stderr, "%s: %s returned %s at head %lld%s%s\n", executor_id.c_str(), it->first.c_str(),
                   std::string(to_string(r.status)).c_str(), static_cast<long long>(r.head), r.refusal ? ": " : "",
                   r.refusal ? r.refusal->message.c_str() : "");
      // busy means another executor holds it: the claim was only advice.
      if (r.status != RunOutcome::busy) ++returned;
      it = running.erase(it);
    }
    if (!moved) std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  executor.stop();
  return 0;
}
