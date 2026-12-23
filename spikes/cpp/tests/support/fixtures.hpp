// Reads the conformance fixtures in place.
#pragma once

#include <filesystem>
#include <functional>
#include <string>
#include <vector>

#include "corbits/json.hpp"
#include "harness.hpp"

namespace corbits::test {

std::string read_file(const std::filesystem::path& path);
// One JSON value per line, each its own document.
std::vector<json::Shared> read_jsonl(const std::filesystem::path& path);
// The same lines as text, as they are written.
std::vector<std::string> read_lines(const std::filesystem::path& path);
// Every file of a folder with that extension, sorted by name.
std::vector<std::filesystem::path> files_in(const std::filesystem::path& dir, std::string_view extension);

// What a judge answers a vector row's `given`, as JSON text; `row` is the
// whole row, for the given's raw text.
using Judge = std::function<std::string(const json::Shared& row, json::Value given)>;

// Checks each row of a pure-function vector file: `judge`'s
// answer must equal the row's `answer` as JSON. The one runner of every
// vector file; answers how many rows it checked.
int run_vectors(Suite& suite, const std::filesystem::path& file, const Judge& judge);

// The answer of a row a function takes, and of one it refuses with `code`.
inline constexpr std::string_view kAccepted = R"("accepted")";
std::string refused(std::string_view code);

}  // namespace corbits::test
