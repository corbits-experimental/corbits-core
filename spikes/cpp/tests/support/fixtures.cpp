#include "fixtures.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>

namespace corbits::test {

std::string read_file(const std::filesystem::path& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) {
    std::fprintf(stderr, "cannot read %s\n", path.c_str());
    std::exit(2);
  }
  std::ostringstream s;
  s << in.rdbuf();
  return s.str();
}

std::vector<std::string> read_lines(const std::filesystem::path& path) {
  std::vector<std::string> lines;
  std::istringstream in(read_file(path));
  for (std::string line; std::getline(in, line);) {
    if (!line.empty()) lines.push_back(line);
  }
  return lines;
}

std::vector<json::Shared> read_jsonl(const std::filesystem::path& path) {
  std::vector<json::Shared> values;
  for (auto& line : read_lines(path)) {
    // A row wraps the event it holds, and a refused one nests past the bound.
    auto v = json::parse_shared(line, json::Document::kMaxDepth + 2);
    if (!v) {
      std::fprintf(stderr, "%s: %s\n", path.c_str(), v.error().c_str());
      std::exit(2);
    }
    values.push_back(std::move(v).value());
  }
  return values;
}

std::vector<std::filesystem::path> files_in(const std::filesystem::path& dir, std::string_view extension) {
  std::vector<std::filesystem::path> files;
  for (const auto& entry : std::filesystem::directory_iterator(dir)) {
    if (entry.path().extension() == extension) files.push_back(entry.path());
  }
  std::sort(files.begin(), files.end());
  return files;
}

int run_vectors(Suite& suite, const std::filesystem::path& file, const Judge& judge) {
  int rows = 0;
  for (const auto& row : read_jsonl(file)) {
    ++rows;
    auto v = row.value();
    auto name = file.parent_path().filename().string() + "/" + file.filename().string() + ": " +
                std::string(*v.find_string("name"));
    auto got = judge(row, *v.find("given"));
    auto doc = json::Document::parse(got, json::Document::kMaxDepth + 2);
    auto want = *v.find("answer");
    suite.check(doc && json::equal(doc->root(), want), name, got + ", the row says " + json::to_string(want));
  }
  return rows;
}

std::string refused(std::string_view code) {
  std::string out;
  json::Writer writer(out);
  writer.begin_object().key("refused").begin_object().key("code").string(code).end_object().end_object();
  return out;
}

}  // namespace corbits::test
