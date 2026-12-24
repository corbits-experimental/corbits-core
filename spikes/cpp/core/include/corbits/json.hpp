// The JSON the format needs, and no more.
//
// A document is its text and a tape: one fixed-size token per value, laid
// out in document order, each container knowing where its subtree ends.
// Strings are decoded in place in the text (an escape is never shorter than
// what it decodes to), so a parsed document is two allocations however many
// values it holds, and every string and number is a view into it. Numbers
// keep their spelling until read; any-value numbers are read as the nearest
// double and written as JavaScript's JSON.stringify writes them. Object key order is kept, so a value writes back as it
// was read.
#pragma once

#include <cstdint>
#include <iterator>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/result.hpp"

namespace corbits::json {

enum class Type : std::uint8_t { null, boolean, number, string, array, object };

struct Token {
  Type type = Type::null;
  bool truth = false;       // a boolean's value
  std::uint32_t begin = 0;  // a string's decoded bytes, a number's spelling
  std::uint32_t size = 0;   // their length, or a container's member count
  std::uint32_t next = 0;   // the token after this value and everything in it
};

class Document;

// A cursor into a document. It borrows the document, which must outlive it.
class Value {
 public:
  Value() = default;
  Value(const Document* doc, std::uint32_t index) : doc_(doc), index_(index) {}

  [[nodiscard]] Type type() const;
  [[nodiscard]] bool is_null() const { return type() == Type::null; }
  [[nodiscard]] bool is_bool() const { return type() == Type::boolean; }
  [[nodiscard]] bool is_number() const { return type() == Type::number; }
  [[nodiscard]] bool is_string() const { return type() == Type::string; }
  [[nodiscard]] bool is_array() const { return type() == Type::array; }
  [[nodiscard]] bool is_object() const { return type() == Type::object; }

  [[nodiscard]] bool boolean() const;
  [[nodiscard]] double number() const;              // the nearest double
  [[nodiscard]] std::string_view spelling() const;  // a number as written
  [[nodiscard]] std::string_view string() const;    // decoded (WTF-8)
  [[nodiscard]] std::uint32_t size() const;         // members or items

  // The member named `key`, if this is an object that has it.
  [[nodiscard]] std::optional<Value> find(std::string_view key) const;
  // The string member named `key`, if there is one.
  [[nodiscard]] std::optional<std::string_view> find_string(std::string_view key) const;

  class Members;
  class Items;
  [[nodiscard]] Members members() const;
  [[nodiscard]] Items items() const;

  [[nodiscard]] const Document* document() const { return doc_; }
  [[nodiscard]] std::uint32_t index() const { return index_; }

 private:
  [[nodiscard]] const Token& token() const;
  const Document* doc_ = nullptr;
  std::uint32_t index_ = 0;
};

class Document {
 public:
  // Parses `text`, decoding its strings in place. Refuses anything that is
  // not one JSON value of valid UTF-8, a duplicate key, a number no double
  // holds, or nesting deeper than `max_depth`.
  static Result<Document, std::string> parse(std::string text, int max_depth = kMaxDepth);

  [[nodiscard]] Value root() const { return {this, 0}; }
  [[nodiscard]] const Token& token(std::uint32_t i) const { return tape_[i]; }
  [[nodiscard]] std::string_view bytes(const Token& t) const { return std::string_view(text_).substr(t.begin, t.size); }
  // What it holds: the bytes of its text and of its tape.
  [[nodiscard]] std::size_t footprint() const { return text_.capacity() + tape_.capacity() * sizeof(Token); }

  // The deepest an event nests, and so how deep the
  // reader recurses. Text that wraps events, as a vector's row does, is
  // read with a little more.
  static constexpr int kMaxDepth = 64;

 private:
  Document() = default;
  friend class Parser;
  std::string text_;
  std::vector<Token> tape_;
};

struct Member {
  std::string_view key;
  Value value;
};

class Value::Members {
 public:
  class iterator {
   public:
    using iterator_category = std::forward_iterator_tag;
    using value_type = Member;
    using difference_type = std::ptrdiff_t;
    iterator() = default;
    iterator(const Document* d, std::uint32_t i) : doc_(d), i_(i) {}
    Member operator*() const;
    iterator& operator++();
    iterator operator++(int) {
      auto t = *this;
      ++*this;
      return t;
    }
    bool operator==(const iterator& o) const { return i_ == o.i_; }

   private:
    const Document* doc_ = nullptr;
    std::uint32_t i_ = 0;
  };
  Members(const Document* d, std::uint32_t first, std::uint32_t end) : doc_(d), first_(first), end_(end) {}
  [[nodiscard]] iterator begin() const { return {doc_, first_}; }
  [[nodiscard]] iterator end() const { return {doc_, end_}; }

 private:
  const Document* doc_;
  std::uint32_t first_;
  std::uint32_t end_;
};

class Value::Items {
 public:
  class iterator {
   public:
    using iterator_category = std::forward_iterator_tag;
    using value_type = Value;
    using difference_type = std::ptrdiff_t;
    iterator() = default;
    iterator(const Document* d, std::uint32_t i) : doc_(d), i_(i) {}
    Value operator*() const { return {doc_, i_}; }
    iterator& operator++();
    iterator operator++(int) {
      auto t = *this;
      ++*this;
      return t;
    }
    bool operator==(const iterator& o) const { return i_ == o.i_; }

   private:
    const Document* doc_ = nullptr;
    std::uint32_t i_ = 0;
  };
  Items(const Document* d, std::uint32_t first, std::uint32_t end) : doc_(d), first_(first), end_(end) {}
  [[nodiscard]] iterator begin() const { return {doc_, first_}; }
  [[nodiscard]] iterator end() const { return {doc_, end_}; }

 private:
  const Document* doc_;
  std::uint32_t first_;
  std::uint32_t end_;
};

// A value that keeps its document alive: how an event's payload is held by
// the state that folded it, without a copy.
class Shared {
 public:
  Shared() = default;
  Shared(std::shared_ptr<const Document> doc, std::uint32_t index) : doc_(std::move(doc)), index_(index) {}
  Shared(std::shared_ptr<const Document> doc, Value v) : doc_(std::move(doc)), index_(v.index()) {}

  [[nodiscard]] bool empty() const { return doc_ == nullptr; }
  [[nodiscard]] Value value() const { return {doc_.get(), index_}; }
  [[nodiscard]] Value operator*() const { return value(); }
  // The same document, another value in it.
  [[nodiscard]] Shared at(Value v) const { return {doc_, v.index()}; }
  [[nodiscard]] const std::shared_ptr<const Document>& document() const { return doc_; }

 private:
  std::shared_ptr<const Document> doc_;
  std::uint32_t index_ = 0;
};

// Parses text into a shared document's root.
Result<Shared, std::string> parse_shared(std::string text, int max_depth = Document::kMaxDepth);

// How deeply `v` nests arrays and objects, `v` itself counted.
int depth(Value v);

// Writes JSON as JSON.stringify does: no white space, strings escaped only
// where they must be, numbers in JavaScript's shortest round-trip form.
class Writer {
 public:
  explicit Writer(std::string& out) : out_(out) {}
  Writer& begin_object();
  Writer& end_object();
  Writer& begin_array();
  Writer& end_array();
  Writer& key(std::string_view k);
  Writer& string(std::string_view s);
  Writer& number(double d);
  Writer& integer(std::int64_t i);
  Writer& boolean(bool b);
  Writer& null();
  Writer& value(Value v);  // a parsed value, written anew
  // A value whose JSON text is already written, inserted as it stands.
  Writer& raw(std::string_view json);

 private:
  void separate();
  std::string& out_;
  bool need_comma_ = false;
};

[[nodiscard]] std::string to_string(Value v);
// The canonical form (JCS, RFC 8785): as above, each object's keys in the
// order of their UTF-16 units.
[[nodiscard]] std::string canonical(Value v);

// JSON equality: an object's key order does not count, numbers compare as
// the doubles they read as.
[[nodiscard]] bool equal(Value a, Value b);

// Numbers as the format reads and writes them.
[[nodiscard]] std::optional<double> read_number(std::string_view spelling);
// Writes `d` as Number.prototype.toString does into `buf`, returns its text.
[[nodiscard]] std::string_view format_number(double d, char (&buf)[32]);
// The integer a number is, when it is one within ±(2^53 − 1).
[[nodiscard]] std::optional<std::int64_t> safe_integer(Value v);

// Unicode code points in WTF-8 text: JSON Schema's and the protocol's length.
[[nodiscard]] std::size_t code_points(std::string_view s);

}  // namespace corbits::json
