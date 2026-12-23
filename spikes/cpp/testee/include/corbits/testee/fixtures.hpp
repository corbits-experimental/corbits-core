// What rows name instead of spelling out: golden logs, and the modules of
// `conformance/modules/registry.json`.
#pragma once

#include <filesystem>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/event.hpp"
#include "corbits/json.hpp"
#include "corbits/modules.hpp"
#include "corbits/result.hpp"

namespace corbits::testee {

// What a subject shows, as JSON text, or what it threw.
using Shown = Result<std::string, std::string>;

// How deep a line of the protocol's rows may nest: an event a row wraps,
// and one too deep to be an event.
inline constexpr int kRowDepth = 256;

// The corpus: `INTERCHANGE_CONFORMANCE`, or the repository's own.
[[nodiscard]] std::filesystem::path conformance_dir();
Result<std::string, std::string> read_file(const std::filesystem::path& path);

// A run as a row gives it, `{ log?, length?, events }`: the first `length`
// events of a golden log, then its own, whether or not they parse.
Result<std::vector<json::Shared>, std::string> run_values(const json::Shared& run);
Result<std::vector<Event>, std::string> run_events(const json::Shared& run);

// The module rows name `name`.
Result<std::unique_ptr<Module>, std::string> make_module(std::string_view name);

std::string to_hex(std::string_view bytes);
Result<std::string, std::string> from_hex(std::string_view hex);

}  // namespace corbits::testee
