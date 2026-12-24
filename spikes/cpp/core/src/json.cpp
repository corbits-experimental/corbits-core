#include "corbits/json.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <map>

namespace corbits::json {

// --- reading -----------------------------------------------------------

class Parser {
 public:
  Parser(Document& doc, int max_depth) : doc_(doc), s_(doc.text_), max_depth_(max_depth) {}

  std::optional<std::string> run() {
    skip_space();
    if (auto e = value(0)) return e;
    skip_space();
    if (pos_ != s_.size()) return "text after the JSON value at byte " + std::to_string(pos_);
    return std::nullopt;
  }

 private:
  using Error = std::optional<std::string>;

  Error fail(std::string_view what) const { return std::string(what) + " at byte " + std::to_string(pos_); }

  void skip_space() {
    while (pos_ < s_.size() && (s_[pos_] == ' ' || s_[pos_] == '\t' || s_[pos_] == '\n' || s_[pos_] == '\r')) ++pos_;
  }

  std::uint32_t push(Type t) {
    doc_.tape_.push_back(Token{.type = t});
    return static_cast<std::uint32_t>(doc_.tape_.size() - 1);
  }

  bool literal(std::string_view word) {
    if (s_.compare(pos_, word.size(), word) != 0) return false;
    pos_ += word.size();
    return true;
  }

  Error value(int depth) {
    if (pos_ >= s_.size()) return fail("unexpected end");
    switch (s_[pos_]) {
      case '{': return object(depth);
      case '[': return array(depth);
      case '"': {
        auto i = push(Type::string);
        return string_into(i);
      }
      case 't':
      case 'f': {
        bool truth = s_[pos_] == 't';
        if (!literal(truth ? "true" : "false")) return fail("invalid literal");
        auto i = push(Type::boolean);
        doc_.tape_[i].truth = truth;
        doc_.tape_[i].next = i + 1;
        return std::nullopt;
      }
      case 'n': {
        if (!literal("null")) return fail("invalid literal");
        auto i = push(Type::null);
        doc_.tape_[i].next = i + 1;
        return std::nullopt;
      }
      default: return number();
    }
  }

  Error object(int depth) {
    if (depth >= max_depth_) return fail("nesting too deep");
    auto i = push(Type::object);
    ++pos_;
    skip_space();
    std::uint32_t count = 0;
    if (pos_ < s_.size() && s_[pos_] == '}') {
      ++pos_;
    } else {
      for (;;) {
        skip_space();
        if (pos_ >= s_.size() || s_[pos_] != '"') return fail("expected a key");
        auto k = push(Type::string);
        if (auto e = string_into(k)) return e;
        if (duplicate(i, k)) return fail("duplicate key");
        skip_space();
        if (pos_ >= s_.size() || s_[pos_] != ':') return fail("expected ':'");
        ++pos_;
        skip_space();
        if (auto e = value(depth + 1)) return e;
        ++count;
        skip_space();
        if (pos_ < s_.size() && s_[pos_] == ',') {
          ++pos_;
          continue;
        }
        if (pos_ < s_.size() && s_[pos_] == '}') {
          ++pos_;
          break;
        }
        return fail("expected ',' or '}'");
      }
    }
    doc_.tape_[i].size = count;
    doc_.tape_[i].next = static_cast<std::uint32_t>(doc_.tape_.size());
    return std::nullopt;
  }

  // A key seen twice would read one way here and another in JavaScript,
  // which keeps the last: refuse it rather than guess.
  bool duplicate(std::uint32_t object, std::uint32_t key) const {
    auto name = doc_.bytes(doc_.tape_[key]);
    for (std::uint32_t j = object + 1; j < key; j = doc_.tape_[j + 1].next) {
      if (doc_.bytes(doc_.tape_[j]) == name) return true;
    }
    return false;
  }

  Error array(int depth) {
    if (depth >= max_depth_) return fail("nesting too deep");
    auto i = push(Type::array);
    ++pos_;
    skip_space();
    std::uint32_t count = 0;
    if (pos_ < s_.size() && s_[pos_] == ']') {
      ++pos_;
    } else {
      for (;;) {
        skip_space();
        if (auto e = value(depth + 1)) return e;
        ++count;
        skip_space();
        if (pos_ < s_.size() && s_[pos_] == ',') {
          ++pos_;
          continue;
        }
        if (pos_ < s_.size() && s_[pos_] == ']') {
          ++pos_;
          break;
        }
        return fail("expected ',' or ']'");
      }
    }
    doc_.tape_[i].size = count;
    doc_.tape_[i].next = static_cast<std::uint32_t>(doc_.tape_.size());
    return std::nullopt;
  }

  static bool digit(char c) { return c >= '0' && c <= '9'; }

  Error number() {
    auto start = pos_;
    if (pos_ < s_.size() && s_[pos_] == '-') ++pos_;
    if (pos_ >= s_.size() || !digit(s_[pos_])) return fail("invalid value");
    if (s_[pos_] == '0') {
      ++pos_;
    } else {
      while (pos_ < s_.size() && digit(s_[pos_])) ++pos_;
    }
    if (pos_ < s_.size() && s_[pos_] == '.') {
      ++pos_;
      if (pos_ >= s_.size() || !digit(s_[pos_])) return fail("invalid number");
      while (pos_ < s_.size() && digit(s_[pos_])) ++pos_;
    }
    if (pos_ < s_.size() && (s_[pos_] == 'e' || s_[pos_] == 'E')) {
      ++pos_;
      if (pos_ < s_.size() && (s_[pos_] == '+' || s_[pos_] == '-')) ++pos_;
      if (pos_ >= s_.size() || !digit(s_[pos_])) return fail("invalid number");
      while (pos_ < s_.size() && digit(s_[pos_])) ++pos_;
    }
    auto spelling = std::string_view(s_).substr(start, pos_ - start);
    // JSON.parse would read Infinity, which JSON.stringify writes as null:
    // such a number cannot round-trip, so the format does not carry one.
    if (!read_number(spelling)) return fail("number out of range");
    auto i = push(Type::number);
    doc_.tape_[i].begin = static_cast<std::uint32_t>(start);
    doc_.tape_[i].size = static_cast<std::uint32_t>(pos_ - start);
    doc_.tape_[i].next = i + 1;
    return std::nullopt;
  }

  static int hex(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
  }

  std::optional<unsigned> read_hex4() {
    if (pos_ + 4 > s_.size()) return std::nullopt;
    unsigned v = 0;
    for (int k = 0; k < 4; ++k) {
      int h = hex(s_[pos_ + static_cast<std::size_t>(k)]);
      if (h < 0) return std::nullopt;
      v = v * 16 + static_cast<unsigned>(h);
    }
    pos_ += 4;
    return v;
  }

  void put(std::size_t& out, unsigned cp) {
    auto b = [&](unsigned v) { s_[out++] = static_cast<char>(v); };
    if (cp < 0x80) {
      b(cp);
    } else if (cp < 0x800) {
      b(0xC0 | (cp >> 6));
      b(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {  // a lone surrogate too: WTF-8, as JavaScript holds it
      b(0xE0 | (cp >> 12));
      b(0x80 | ((cp >> 6) & 0x3F));
      b(0x80 | (cp & 0x3F));
    } else {
      b(0xF0 | (cp >> 18));
      b(0x80 | ((cp >> 12) & 0x3F));
      b(0x80 | ((cp >> 6) & 0x3F));
      b(0x80 | (cp & 0x3F));
    }
  }

  // Length of the UTF-8 sequence at pos_, 0 when it is not valid UTF-8
  // (overlong, a surrogate, past U+10FFFF, cut short).
  std::size_t utf8_length() const {
    auto u = [&](std::size_t k) { return static_cast<unsigned char>(s_[pos_ + k]); };
    unsigned c = u(0);
    std::size_t n = c < 0xC2 ? 0 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : c < 0xF5 ? 4 : 0;
    if (n == 0 || pos_ + n > s_.size()) return 0;
    for (std::size_t k = 1; k < n; ++k) {
      if ((u(k) & 0xC0) != 0x80) return 0;
    }
    if (n == 3 && ((c == 0xE0 && u(1) < 0xA0) || (c == 0xED && u(1) >= 0xA0))) return 0;
    if (n == 4 && ((c == 0xF0 && u(1) < 0x90) || (c == 0xF4 && u(1) >= 0x90))) return 0;
    return n;
  }

  Error string_into(std::uint32_t i) {
    ++pos_;  // the opening quote
    std::size_t out = pos_;
    doc_.tape_[i].begin = static_cast<std::uint32_t>(out);
    for (;;) {
      if (pos_ >= s_.size()) return fail("unterminated string");
      auto c = static_cast<unsigned char>(s_[pos_]);
      if (c == '"') break;
      if (c < 0x20) return fail("control character in string");
      if (c == '\\') {
        ++pos_;
        if (pos_ >= s_.size()) return fail("unterminated string");
        char e = s_[pos_++];
        switch (e) {
          case '"': s_[out++] = '"'; break;
          case '\\': s_[out++] = '\\'; break;
          case '/': s_[out++] = '/'; break;
          case 'b': s_[out++] = '\b'; break;
          case 'f': s_[out++] = '\f'; break;
          case 'n': s_[out++] = '\n'; break;
          case 'r': s_[out++] = '\r'; break;
          case 't': s_[out++] = '\t'; break;
          case 'u': {
            auto cp = read_hex4();
            if (!cp) return fail("invalid \\u escape");
            unsigned code = *cp;
            if (code >= 0xD800 && code < 0xDC00 && s_.compare(pos_, 2, "\\u") == 0) {
              auto save = pos_;
              pos_ += 2;
              auto low = read_hex4();
              if (low && *low >= 0xDC00 && *low < 0xE000) {
                code = 0x10000 + ((code - 0xD800) << 10) + (*low - 0xDC00);
              } else {
                pos_ = save;
              }
            }
            put(out, code);
            break;
          }
          default: return fail("invalid escape");
        }
        continue;
      }
      if (c < 0x80) {
        s_[out++] = s_[pos_++];
        continue;
      }
      auto n = utf8_length();
      if (n == 0) return fail("invalid UTF-8");
      for (std::size_t k = 0; k < n; ++k) s_[out++] = s_[pos_++];
    }
    ++pos_;  // the closing quote
    doc_.tape_[i].size = static_cast<std::uint32_t>(out - doc_.tape_[i].begin);
    doc_.tape_[i].next = i + 1;
    return std::nullopt;
  }

  Document& doc_;
  std::string& s_;
  std::size_t pos_ = 0;
  int max_depth_;
};

Result<Document, std::string> Document::parse(std::string text, int max_depth) {
  Document doc;
  doc.text_ = std::move(text);
  // Most values take a handful of bytes; a guess spares the regrowths.
  doc.tape_.reserve(doc.text_.size() / 8 + 4);
  Parser p(doc, max_depth);
  if (auto e = p.run()) return Err{std::move(*e)};
  doc.tape_.shrink_to_fit();
  return doc;
}

Result<Shared, std::string> parse_shared(std::string text, int max_depth) {
  auto doc = Document::parse(std::move(text), max_depth);
  if (!doc) return Err{std::move(doc).error()};
  return Shared(std::make_shared<const Document>(std::move(doc).value()), 0);
}

// Recurses no deeper than the document it reads was parsed to hold.
int depth(Value v) {
  int inner = 0;
  if (v.is_object()) {
    for (auto m : v.members()) inner = std::max(inner, depth(m.value));
  } else if (v.is_array()) {
    for (auto x : v.items()) inner = std::max(inner, depth(x));
  } else {
    return 0;
  }
  return inner + 1;
}

// --- values ------------------------------------------------------------

const Token& Value::token() const {
  return doc_->token(index_);
}
Type Value::type() const {
  return token().type;
}
bool Value::boolean() const {
  return token().truth;
}
std::string_view Value::spelling() const {
  return doc_->bytes(token());
}
std::string_view Value::string() const {
  return doc_->bytes(token());
}
std::uint32_t Value::size() const {
  return token().size;
}

double Value::number() const {
  return read_number(spelling()).value_or(0);
}

std::optional<Value> Value::find(std::string_view key) const {
  if (!is_object()) return std::nullopt;
  for (auto m : members()) {
    if (m.key == key) return m.value;
  }
  return std::nullopt;
}

std::optional<std::string_view> Value::find_string(std::string_view key) const {
  auto v = find(key);
  if (!v || !v->is_string()) return std::nullopt;
  return v->string();
}

Value::Members Value::members() const {
  const auto& t = token();
  return {doc_, index_ + 1, t.type == Type::object ? t.next : index_ + 1};
}

Value::Items Value::items() const {
  const auto& t = token();
  return {doc_, index_ + 1, t.type == Type::array ? t.next : index_ + 1};
}

Member Value::Members::iterator::operator*() const {
  return {doc_->bytes(doc_->token(i_)), Value(doc_, i_ + 1)};
}

Value::Members::iterator& Value::Members::iterator::operator++() {
  i_ = doc_->token(i_ + 1).next;
  return *this;
}

Value::Items::iterator& Value::Items::iterator::operator++() {
  i_ = doc_->token(i_).next;
  return *this;
}

// --- numbers -----------------------------------------------------------

std::optional<double> read_number(std::string_view s) {
  double d = 0;
  const char* first = s.data();
  const char* last = s.data() + s.size();
  // from_chars takes no leading '+', and JSON has none; '-' it reads.
  auto r = std::from_chars(first, last, d);
  if (r.ec != std::errc() || r.ptr != last || !std::isfinite(d)) return std::nullopt;
  return d;
}

std::string_view format_number(double d, char (&buf)[32]) {
  if (!std::isfinite(d)) {
    std::memcpy(buf, "null", 4);
    return {buf, 4};
  }
  if (d == 0) {  // -0 too: JSON.stringify writes "0"
    buf[0] = '0';
    return {buf, 1};
  }
  // The shortest digits that read back as `d`, then laid out as
  // Number.prototype.toString lays them out (ECMA-262 Number::toString).
  char sci[32];
  auto r = std::to_chars(sci, sci + sizeof sci, d, std::chars_format::scientific);
  std::string_view text(sci, static_cast<std::size_t>(r.ptr - sci));
  bool negative = text.front() == '-';
  if (negative) text.remove_prefix(1);
  auto e = text.find('e');
  char digits[20];
  int k = 0;
  for (char c : text.substr(0, e)) {
    if (c != '.') digits[k++] = c;
  }
  int exponent = 0;
  auto exp_text = text.substr(e + 1);
  if (exp_text.front() == '+') exp_text.remove_prefix(1);
  std::from_chars(exp_text.data(), exp_text.data() + exp_text.size(), exponent);
  int n = exponent + 1;  // where the decimal point goes

  std::size_t out = 0;
  auto put = [&](char c) { buf[out++] = c; };
  if (negative) put('-');
  if (k <= n && n <= 21) {
    for (int i = 0; i < k; ++i) put(digits[i]);
    for (int i = k; i < n; ++i) put('0');
  } else if (0 < n && n <= 21) {
    for (int i = 0; i < n; ++i) put(digits[i]);
    put('.');
    for (int i = n; i < k; ++i) put(digits[i]);
  } else if (-6 < n && n <= 0) {
    put('0');
    put('.');
    for (int i = 0; i < -n; ++i) put('0');
    for (int i = 0; i < k; ++i) put(digits[i]);
  } else {
    put(digits[0]);
    if (k > 1) {
      put('.');
      for (int i = 1; i < k; ++i) put(digits[i]);
    }
    put('e');
    put(n - 1 < 0 ? '-' : '+');
    char ebuf[8];
    auto er = std::to_chars(ebuf, ebuf + sizeof ebuf, std::abs(n - 1));
    for (const char* p = ebuf; p != er.ptr; ++p) put(*p);
  }
  return {buf, out};
}

std::optional<std::int64_t> safe_integer(Value v) {
  if (!v.is_number()) return std::nullopt;
  constexpr double kMax = 9007199254740991.0;  // 2^53 − 1
  double d = v.number();
  if (d != std::trunc(d) || d > kMax || d < -kMax) return std::nullopt;
  return static_cast<std::int64_t>(d);
}

std::size_t code_points(std::string_view s) {
  std::size_t n = 0;
  for (char c : s) {
    if ((static_cast<unsigned char>(c) & 0xC0) != 0x80) ++n;
  }
  return n;
}

// --- writing -----------------------------------------------------------

void Writer::separate() {
  if (need_comma_) out_ += ',';
  need_comma_ = false;
}

Writer& Writer::begin_object() {
  separate();
  out_ += '{';
  return *this;
}

Writer& Writer::end_object() {
  out_ += '}';
  need_comma_ = true;
  return *this;
}

Writer& Writer::begin_array() {
  separate();
  out_ += '[';
  return *this;
}

Writer& Writer::end_array() {
  out_ += ']';
  need_comma_ = true;
  return *this;
}

Writer& Writer::key(std::string_view k) {
  string(k);
  out_ += ':';
  need_comma_ = false;
  return *this;
}

Writer& Writer::string(std::string_view s) {
  separate();
  static constexpr char kHex[] = "0123456789abcdef";
  out_ += '"';
  for (std::size_t i = 0; i < s.size(); ++i) {
    auto c = static_cast<unsigned char>(s[i]);
    switch (c) {
      case '"': out_ += "\\\""; continue;
      case '\\': out_ += "\\\\"; continue;
      case '\b': out_ += "\\b"; continue;
      case '\f': out_ += "\\f"; continue;
      case '\n': out_ += "\\n"; continue;
      case '\r': out_ += "\\r"; continue;
      case '\t': out_ += "\\t"; continue;
      default: break;
    }
    if (c < 0x20) {
      out_ += "\\u00";
      out_ += kHex[c >> 4];
      out_ += kHex[c & 0xF];
    } else if (c == 0xED && i + 2 < s.size() && static_cast<unsigned char>(s[i + 1]) >= 0xA0) {
      // A lone surrogate, which JSON.stringify writes as an escape.
      unsigned cp = 0xD000 | ((static_cast<unsigned>(s[i + 1]) & 0x3F) << 6) | (static_cast<unsigned>(s[i + 2]) & 0x3F);
      out_ += "\\u";
      for (int shift = 12; shift >= 0; shift -= 4) out_ += kHex[(cp >> shift) & 0xF];
      i += 2;
    } else {
      out_ += static_cast<char>(c);
    }
  }
  out_ += '"';
  need_comma_ = true;
  return *this;
}

Writer& Writer::number(double d) {
  separate();
  char buf[32];
  out_ += format_number(d, buf);
  need_comma_ = true;
  return *this;
}

Writer& Writer::integer(std::int64_t i) {
  separate();
  char buf[24];
  auto r = std::to_chars(buf, buf + sizeof buf, i);
  out_.append(buf, static_cast<std::size_t>(r.ptr - buf));
  need_comma_ = true;
  return *this;
}

Writer& Writer::boolean(bool b) {
  separate();
  out_ += b ? "true" : "false";
  need_comma_ = true;
  return *this;
}

Writer& Writer::null() {
  separate();
  out_ += "null";
  need_comma_ = true;
  return *this;
}

Writer& Writer::raw(std::string_view json) {
  separate();
  out_ += json;
  need_comma_ = true;
  return *this;
}

Writer& Writer::value(Value v) {
  switch (v.type()) {
    case Type::null: return null();
    case Type::boolean: return boolean(v.boolean());
    case Type::number: return number(v.number());
    case Type::string: return string(v.string());
    case Type::array:
      begin_array();
      for (auto item : v.items()) value(item);
      return end_array();
    case Type::object:
      begin_object();
      for (auto m : v.members()) {
        key(m.key);
        value(m.value);
      }
      return end_object();
  }
  return *this;
}

std::string to_string(Value v) {
  std::string out;
  Writer(out).value(v);
  return out;
}

bool equal(Value a, Value b) {
  if (a.type() != b.type()) return false;
  switch (a.type()) {
    case Type::null: return true;
    case Type::boolean: return a.boolean() == b.boolean();
    case Type::number: return a.number() == b.number();
    case Type::string: return a.string() == b.string();
    case Type::array: {
      if (a.size() != b.size()) return false;
      auto bi = b.items().begin();
      for (auto item : a.items()) {
        if (!equal(item, *bi++)) return false;
      }
      return true;
    }
    case Type::object: {
      if (a.size() != b.size()) return false;
      for (auto m : a.members()) {
        auto other = b.find(m.key);
        if (!other || !equal(m.value, *other)) return false;
      }
      return true;
    }
  }
  return false;
}

// --- the canonical form -----------------------------------------------

namespace {

std::u16string utf16(std::string_view s) {
  std::u16string out;
  for (std::size_t i = 0; i < s.size();) {
    auto lead = static_cast<unsigned char>(s[i]);
    std::size_t n = lead < 0x80 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
    std::uint32_t c = n == 1 ? lead : lead & (0xFFU >> (n + 1));
    for (std::size_t j = 1; j < n; ++j) c = c << 6 | (static_cast<unsigned char>(s[i + j]) & 0x3FU);
    i += n;
    if (c >= 0x10000) {
      out += static_cast<char16_t>(0xD7C0 + (c >> 10));
      out += static_cast<char16_t>(0xDC00 + (c & 0x3FF));
    } else {
      out += static_cast<char16_t>(c);
    }
  }
  return out;
}

void write_canonical(Writer& w, Value v) {
  if (v.is_array()) {
    w.begin_array();
    for (auto item : v.items()) write_canonical(w, item);
    w.end_array();
  } else if (v.is_object()) {
    std::map<std::u16string, Member> members;
    for (auto m : v.members()) members.emplace(utf16(m.key), m);
    w.begin_object();
    for (const auto& [_, m] : members) {
      w.key(m.key);
      write_canonical(w, m.value);
    }
    w.end_object();
  } else {
    w.value(v);
  }
}

}  // namespace

std::string canonical(Value v) {
  std::string out;
  Writer w(out);
  write_canonical(w, v);
  return out;
}

}  // namespace corbits::json
