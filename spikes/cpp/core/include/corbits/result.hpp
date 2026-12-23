// Errors as values. The core builds without exceptions, and C++20 has no
// std::expected, so every operation that can refuse returns a Result.
#pragma once

#include <cstdlib>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

namespace corbits {

// Tags the error side, so a Result<std::string, std::string> stays unambiguous.
template <class E>
struct Err {
  E error;
};
template <class E>
Err(E) -> Err<E>;

template <class T, class E>
class [[nodiscard]] Result {
 public:
  Result(T value) : v_(std::in_place_index<0>, std::move(value)) {}  // NOLINT(google-explicit-constructor)
  template <class F>
    requires std::is_constructible_v<E, F>
  Result(Err<F> err) : v_(std::in_place_index<1>, E(std::move(err.error))) {}  // NOLINT

  [[nodiscard]] bool ok() const noexcept { return v_.index() == 0; }
  explicit operator bool() const noexcept { return ok(); }

  // Reading the side that is not there is a programming error; without
  // exceptions the only honest answer is to stop.
  T& value() & { return *checked<0>(); }
  const T& value() const& { return *checked<0>(); }
  T&& value() && { return std::move(*checked<0>()); }
  E& error() & { return *checked<1>(); }
  const E& error() const& { return *checked<1>(); }
  E&& error() && { return std::move(*checked<1>()); }

  T* operator->() { return checked<0>(); }
  const T* operator->() const { return checked<0>(); }
  T& operator*() & { return value(); }
  const T& operator*() const& { return value(); }

 private:
  template <std::size_t I>
  auto* checked() {
    auto* p = std::get_if<I>(&v_);
    if (p == nullptr) std::abort();
    return p;
  }
  template <std::size_t I>
  const auto* checked() const {
    const auto* p = std::get_if<I>(&v_);
    if (p == nullptr) std::abort();
    return p;
  }
  std::variant<T, E> v_;
};

// A protocol Failure (with `rule` from 0.24.0).
struct Failure {
  std::string message;
  std::optional<std::string> code;
  std::optional<bool> retryable;
  std::optional<double> retry_after_ms;
  std::optional<std::string> rule;
};

[[nodiscard]] inline Failure failure(std::string code, std::string message) {
  return Failure{.message = std::move(message), .code = std::move(code)};
}

// What a parse refuses: sentences that each name a path, what it must be
// and what it was.
using Issues = std::vector<std::string>;

// Issues as one message tells them.
[[nodiscard]] inline std::string joined(const Issues& issues) {
  std::string out;
  for (const auto& i : issues) {
    if (!out.empty()) out += "; ";
    out += i;
  }
  return out;
}

}  // namespace corbits
