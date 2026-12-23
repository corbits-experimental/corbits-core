// Transport security: a client sends its credential to an endpoint, or
// refuses it for the reason every vector of
// conformance/transport/endpoints.jsonl says.
#include <filesystem>
#include <string>

#include "corbits/transport.hpp"
#include "fixtures.hpp"
#include "harness.hpp"

namespace fs = std::filesystem;
using namespace corbits;

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  fs::path root = argv[1];
  test::Suite suite("transport");
  int vectors =
      test::run_vectors(suite, root / "transport/endpoints.jsonl", [](const json::Shared&, json::Value given) {
        EndpointOptions options;
        auto insecure = given.find("insecure");
        options.insecure = insecure && insecure->boolean();
        if (auto ca = given.find_string("ca")) options.ca = std::string(*ca);
        if (auto pin = given.find_string("pin")) options.pin = std::string(*pin);
        auto refusal = endpoint_refusal(*given.find_string("endpoint"), options);
        return refusal ? test::refused(refusal->reason) : std::string(test::kAccepted);
      });

  for (std::string_view endpoint : {"http://user:hunter2@localhost:8080", "HTTP://user:hunter2@LOCALHOST"}) {
    auto refusal = endpoint_refusal(endpoint);
    suite.check(refusal && refusal->message.find("hunter2") == std::string::npos, endpoint,
                refusal ? refusal->message : "accepted");
  }

  // What a worker connects to: the parts as written.
  auto read = [&](std::string_view endpoint, std::string_view host, std::optional<std::uint16_t> port,
                  std::string_view path) {
    auto opened = open_endpoint(endpoint);
    suite.check(opened && opened->host == host && opened->port == port && opened->path == path, endpoint,
                opened ? opened->host + " " + opened->path : opened.error().message);
  };
  read("http://127.0.0.1:8080", "127.0.0.1", 8080, "");
  read("http://localhost:8080/hub/", "localhost", 8080, "/hub/");
  read("http://[::1]", "[::1]", std::nullopt, "");
  read("https://hub.example", "hub.example", std::nullopt, "");
  suite.note(std::to_string(vectors) + " endpoints");
  return suite.finish();
}
