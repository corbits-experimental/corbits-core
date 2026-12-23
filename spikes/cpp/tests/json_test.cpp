// The JSON layer's own rules: numbers as JavaScript reads and writes them,
// strings as JSON.stringify escapes them, lengths in code points.
#include <string>

#include "corbits/json.hpp"
#include "harness.hpp"

using namespace corbits;

namespace {

std::string roundtrip(std::string text) {
  auto doc = json::Document::parse(std::move(text));
  return doc ? json::to_string(doc->root()) : "error: " + doc.error();
}

}  // namespace

int main() {
  test::Suite suite("json");
  struct Case {
    const char* in;
    const char* out;
  };
  const Case cases[] = {
      {"1", "1"},
      {"1.0", "1"},
      {"1e0", "1"},
      {"-0", "0"},
      {"0.1", "0.1"},
      {"9007199254740993", "9007199254740992"},
      {"1e21", "1e+21"},
      {"123456789012345678901", "123456789012345680000"},
      {"1e-7", "1e-7"},
      {"0.000001", "0.000001"},
      {"1.5e300", "1.5e+300"},
      {"-2.5E-3", "-0.0025"},
      {"[1,{\"b\":2,\"a\":[true,false,null]}]", "[1,{\"b\":2,\"a\":[true,false,null]}]"},
      {"\"\\u00e9\\n\\u0001\\/\"", "\"\xc3\xa9\\n\\u0001/\""},
      {"\"\\ud83d\\ude00\"", "\"\xf0\x9f\x98\x80\""},
      {"\"\\ud800\"", "\"\\ud800\""},
      {" { \"a\" : 1 } ", "{\"a\":1}"},
  };
  for (const auto& c : cases) {
    auto got = roundtrip(c.in);
    suite.check(got == c.out, c.in, got);
  }
  for (const char* bad :
       {"", "01", "1.", "{\"a\":1,\"a\":2}", "[1,]", "\"\x01\"", "\"\xc0\xaf\"", "1e400", "tru", "\"\xed\xa0\x80\""}) {
    suite.check(!json::Document::parse(bad).ok(), std::string("refuses ") + bad);
  }
  auto doc = json::Document::parse("\"a\xc3\xa9\xf0\x9f\x98\x80\\ud800\"");
  suite.check(doc.ok() && json::code_points(doc->root().string()) == 4, "code points");
  return suite.finish();
}
