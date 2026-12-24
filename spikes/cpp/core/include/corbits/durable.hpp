// Durable functions: a run written as a C++ coroutine whose every wait is a
// step in the run's log, so that any executor goes on where another left off.
//
//   durable::Flow<durable::Value> refund(durable::Context& run, durable::Value order) {
//     auto charge = co_await run.call("charge", order)
//                       .retry({.attempts = 3, .backoff_ms = 1000})
//                       .undo(durable::Undo::call("refund", order).output_as("charge"));
//     auto answer = co_await run.race(durable::racer("person", run.gate(durable::GateType::approval, charge)),
//                                     durable::racer("late", run.sleep(3600000)));
//     if (answer.winner == "late") co_return Err{failure("expired", "nobody answered in an hour")};
//     co_return answer.value;
//   }
//
// The function is run again from its beginning at every decision, and is
// handed what the log says its steps gave. So it must do the same each time:
// no clock but `now`, no chance, no effect but its steps. Its frames are
// destroyed at the end of every decision, so a destructor in one runs then
// too, and not only when its branch was let go.
//
// Nothing here throws. A step or a flow that fails ends the flow that awaits
// it with the same failure; `caught` hands it back as a Result instead.
#pragma once

#include <coroutine>
#include <cstdint>
#include <cstdlib>
#include <functional>
#include <limits>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>
#include <vector>

#include "corbits/director.hpp"
#include "corbits/json.hpp"
#include "corbits/modules.hpp"
#include "corbits/result.hpp"
#include "corbits/state.hpp"

namespace corbits::durable {

using Value = json::Shared;

// A failed attempt is followed by another, up to `attempts` in all, unless
// its code is one of `unless` or `only` names others. One that may have had
// its effect (a call, op, prompt or child that ran out of time, say) is made
// again only where the step is idempotent.
struct Retry {
  std::int64_t attempts = 1;
  std::int64_t backoff_ms = 0;                   // before the second attempt, and doubled for each after
  std::optional<std::int64_t> max_backoff_ms{};  // where the doubling stops; a day when absent
  std::vector<std::string> only{};
  std::vector<std::string> unless{};
};

enum class GateType : std::uint8_t { approval, answer };

struct Source {
  std::string source_id;
  std::optional<std::string> model{};
};

namespace detail {

class Run;
class StepWait;

// What a step asks for, as its record in the log says it.
struct Request {
  std::string key;  // `call`, `gate`, ...
  Value ask;        // what stands under the key
  std::string name;
  std::optional<Retry> retry{};
  std::optional<std::int64_t> timeout_ms{};
  bool idempotent = false;
  std::optional<std::string> output_as{};  // an undo's
  std::shared_ptr<const Request> undo{};
};

}  // namespace detail

// What takes a step's effect back: once the function failed or was stopped, or
// when it asks (Context::undo). It is read from the log and may be made twice,
// so it has to be idempotent. It is tried ten times, a second and more apart,
// unless `retry` says otherwise.
class Undo {
 public:
  [[nodiscard]] static Undo call(std::string tool, Value with);
  [[nodiscard]] static Undo op(std::string module, std::string op, Value with);
  [[nodiscard]] static Undo child(std::string director, Value with, std::optional<std::string> hash = std::nullopt);

  [[nodiscard]] Undo retry(Retry r) && { return request_.retry = std::move(r), std::move(*this); }
  [[nodiscard]] Undo timeout_ms(std::int64_t ms) && { return request_.timeout_ms = ms, std::move(*this); }
  // Sends the step's output as this key of `with`, or without the key when
  // what the step gave is not known.
  [[nodiscard]] Undo output_as(std::string key) && { return request_.output_as = std::move(key), std::move(*this); }

 private:
  friend class Step;
  explicit Undo(detail::Request request);
  detail::Request request_;
};

// A step not yet begun: it begins when it is awaited, or when the group or
// race it is a branch of begins it. It gives a Value.
class [[nodiscard]] Step {
 public:
  // The step's name in the log, in place of its tool's, director's, op's or
  // signal's. A name used before is numbered.
  Step named(std::string name) && { return request_.name = std::move(name), std::move(*this); }
  Step retry(Retry r) && { return request_.retry = std::move(r), std::move(*this); }
  // Bounds each attempt, which fails with the code `timeout`.
  Step timeout_ms(std::int64_t ms) && { return request_.timeout_ms = ms, std::move(*this); }
  // It may be made twice: tried again though an attempt may have had its
  // effect. A prompt is so from the start, and an op whose module says so.
  Step idempotent(bool twice = true) && { return request_.idempotent = twice, std::move(*this); }
  Step undo(Undo u) && {
    request_.undo = std::make_shared<const detail::Request>(std::move(u.request_));
    return std::move(*this);
  }

 private:
  friend class Context;
  friend class detail::StepWait;
  Step(detail::Run& run, detail::Request request) : run_(&run), request_(std::move(request)) {}
  detail::Run* run_;
  detail::Request request_;
};

template <class T>
class Flow;

namespace detail {

class Branches;
class Wait;

// What every flow's promise is: whether it has ended, how, and what it waits
// on until then.
class PromiseBase {
 public:
  std::suspend_always initial_suspend() noexcept { return {}; }
  std::suspend_always final_suspend() noexcept { return {}; }
  void unhandled_exception() noexcept { std::abort(); }

  [[nodiscard]] bool ended() const { return ended_; }
  [[nodiscard]] const std::optional<Failure>& failure() const { return failure_; }
  void end() { ended_ = true; }
  // Ends the flow where it stands; its frame goes with its owner.
  void fail(Failure f) {
    failure_ = std::move(f);
    ended_ = true;
  }

  Wait* on = nullptr;             // while suspended
  Branches* branch_of = nullptr;  // the wait of another flow this one is a branch of
  std::size_t place = 0;          // among those branches
  std::coroutine_handle<> handle;

 private:
  std::optional<Failure> failure_;
  bool ended_ = false;
};

// What a flow is suspended on. Lives in the flow's frame, and is destroyed
// with it when the flow is let go.
class Wait {
 public:
  Wait() = default;
  Wait(const Wait&) = delete;
  Wait& operator=(const Wait&) = delete;
  // The failure that ends the waiting flow, or null when it goes on.
  [[nodiscard]] virtual const Failure* uncaught() const = 0;

  [[nodiscard]] bool await_ready() const noexcept { return false; }
  template <class P>
  bool await_suspend(std::coroutine_handle<P> h) {
    owner = &h.promise();
    owner->on = this;
    if (!begin()) return true;
    const auto* f = uncaught();
    if (f == nullptr) return false;
    owner->fail(*f);
    return true;
  }

  PromiseBase* owner = nullptr;

 protected:
  ~Wait() = default;
  // Begins what is waited for; true when it is over already.
  virtual bool begin() = 0;
};

// A wait for other flows.
class Branches : public Wait {
 public:
  // A branch ended after it had waited; true when the whole wait is over.
  virtual bool branch_ended(PromiseBase& branch) = 0;

 protected:
  ~Branches() = default;
};

// Runs a flow from its beginning to its first wait or its end.
void start(PromiseBase& flow, Branches* branch_of);
// Goes on from a wait that is over: the flow that waited, and each that
// waited for it in turn, until one waits again.
void go_on(PromiseBase& flow);

class StepWait : public Wait {
 public:
  explicit StepWait(Step step) : run_(step.run_), request_(std::move(step.request_)) {}
  [[nodiscard]] const Request& request() const { return request_; }
  void settle(Result<Value, Failure> result) { result_ = std::move(result); }

 protected:
  ~StepWait();
  std::optional<Result<Value, Failure>> result_;

 private:
  // In the header, as every virtual here: the core has no RTTI, and a user
  // built with it finds no typeinfo for a class whose vtable is the core's.
  bool begin() final { return refused(); }
  // Asks the run for the step; true when it is one no log could hold.
  bool refused();
  friend class Run;
  Run* run_;
  Request request_;
  // Where the run holds it: by its turn until it is recorded, then by its id.
  std::uint64_t turn_ = 0;
  std::string id_;
};

// A step awaited as its value, and one awaited as its outcome.
class StepValue final : public StepWait {
 public:
  using StepWait::StepWait;
  [[nodiscard]] const Failure* uncaught() const override {
    return result_ && !result_->ok() ? &result_->error() : nullptr;
  }
  Value await_resume() { return std::move(*result_).value(); }
};
class StepResult final : public StepWait {
 public:
  using StepWait::StepWait;
  [[nodiscard]] const Failure* uncaught() const override { return nullptr; }
  Result<Value, Failure> await_resume() { return std::move(*result_); }
};

template <class T>
class Promise;
template <class T>
class One;
template <class T>
class All;
template <class T>
class Race;

}  // namespace detail

template <class A>
struct Caught {
  A inner;
};

// A coroutine of steps: the durable function itself, or a part of it. It
// begins when awaited, gives a T, and fails with what it co_returns as Err.
template <class T>
class [[nodiscard]] Flow {
 public:
  using promise_type = detail::Promise<T>;

  // A step is a flow of one step, so either may stand as a branch.
  Flow(Step step)  // NOLINT(google-explicit-constructor)
    requires std::is_same_v<T, Value>
      : Flow(of(std::move(step))) {}
  Flow(Flow&& o) noexcept : handle_(std::exchange(o.handle_, nullptr)) {}
  Flow& operator=(Flow&& o) noexcept {
    if (this != &o) {
      drop();
      handle_ = std::exchange(o.handle_, nullptr);
    }
    return *this;
  }
  ~Flow() { drop(); }

  [[nodiscard]] promise_type& promise() const { return handle_.promise(); }
  // Lets go of it, wherever it stands.
  void drop() {
    if (auto h = std::exchange(handle_, nullptr)) h.destroy();
  }

 private:
  friend promise_type;
  explicit Flow(std::coroutine_handle<promise_type> h) : handle_(h) {}
  static Flow of(Step step) { co_return co_await std::move(step); }
  std::coroutine_handle<promise_type> handle_;
};

// The outcome of a step or a flow as a value, its failure included.
[[nodiscard]] inline Caught<Step> caught(Step step) {
  return {std::move(step)};
}
template <class T>
[[nodiscard]] Caught<Flow<T>> caught(Flow<T> flow) {
  return {std::move(flow)};
}

template <class T>
struct Racer {
  std::string name;
  Flow<T> run;
};
[[nodiscard]] inline Racer<Value> racer(std::string name, Step step) {
  return {std::move(name), std::move(step)};
}
template <class T>
[[nodiscard]] Racer<T> racer(std::string name, Flow<T> flow) {
  return {std::move(name), std::move(flow)};
}

template <class T>
struct Won {
  std::string winner;
  T value;
};

inline constexpr std::size_t kNoLimit = std::numeric_limits<std::size_t>::max();

namespace detail {

template <class T>
class Promise final : public PromiseBase {
 public:
  Flow<T> get_return_object() {
    auto h = std::coroutine_handle<Promise>::from_promise(*this);
    handle = h;
    return Flow<T>(h);
  }
  void return_value(T value) {
    value_ = std::move(value);
    end();
  }
  template <class F>
  void return_value(Err<F> err) {
    fail(Failure(std::move(err.error)));
  }
  void return_value(Result<T, Failure> result) {
    if (!result) return fail(std::move(result).error());
    return_value(std::move(result).value());
  }
  [[nodiscard]] T take() { return std::move(*value_); }
  [[nodiscard]] Result<T, Failure> result() {
    if (failure()) return Err{*failure()};
    return take();
  }

  // Only what the log keeps can be awaited: anything else would be lost with
  // the process, so it does not compile.
  StepValue await_transform(Step step) { return StepValue(std::move(step)); }
  StepResult await_transform(Caught<Step> c) { return StepResult(std::move(c.inner)); }
  template <class U>
  One<U> await_transform(Flow<U> flow) {
    return One<U>(std::move(flow));
  }
  template <class U>
  auto await_transform(Caught<Flow<U>> c) {
    return typename One<U>::Caught(std::move(c.inner));
  }
  template <class U>
  All<U>& await_transform(All<U>& all) {
    return all;
  }
  template <class U>
  Race<U>& await_transform(Race<U>& race) {
    return race;
  }

 private:
  std::optional<T> value_;
};

template <class T>
class OneBase : public Branches {
 public:
  OneBase(Flow<T> flow, bool caught) : flow_(std::move(flow)), caught_(caught) {}
  [[nodiscard]] const Failure* uncaught() const final {
    const auto& f = flow_.promise().failure();
    return caught_ || !f ? nullptr : &*f;
  }
  bool branch_ended(PromiseBase&) final { return true; }

 protected:
  ~OneBase() = default;
  bool begin() final {
    start(flow_.promise(), this);
    return flow_.promise().ended();
  }
  Flow<T> flow_;
  bool caught_;
};

template <class T>
class One final : public OneBase<T> {
 public:
  explicit One(Flow<T> flow) : OneBase<T>(std::move(flow), false) {}
  T await_resume() { return this->flow_.promise().take(); }

  class Caught final : public OneBase<T> {
   public:
    explicit Caught(Flow<T> flow) : OneBase<T>(std::move(flow), true) {}
    Result<T, Failure> await_resume() { return this->flow_.promise().result(); }
  };
};

// Every branch, at most `most` of them at once: begun in order, each run to
// its next wait, one that ended making place for the next. The first that
// fails, fails it.
template <class T>
class All final : public Branches {
 public:
  All(std::vector<Flow<T>> branches, std::size_t most) : branches_(std::move(branches)), most_(most) {
    values_.resize(branches_.size());
  }
  [[nodiscard]] const Failure* uncaught() const override { return failure_ ? &*failure_ : nullptr; }
  std::vector<T> await_resume() {
    std::vector<T> out;
    out.reserve(values_.size());
    for (auto& v : values_) out.push_back(std::move(*v));
    return out;
  }
  bool branch_ended(PromiseBase& branch) override { return take(branch.place) || begin(); }

 private:
  bool begin() override {
    while (running_ < most_ && next_ < branches_.size()) {
      auto i = next_++;
      ++running_;
      branches_[i].promise().place = i;
      start(branches_[i].promise(), this);
      if (branches_[i].promise().ended() && take(i)) return true;
    }
    return ended_ == branches_.size();
  }
  // Takes what branch `i` ended with; true when that settles the group.
  bool take(std::size_t i) {
    --running_;
    ++ended_;
    auto& p = branches_[i].promise();
    if (p.failure()) {
      failure_ = p.failure();
      for (auto& b : branches_) b.drop();
      return true;
    }
    values_[i] = p.take();
    branches_[i].drop();
    return ended_ == branches_.size();
  }

  std::vector<Flow<T>> branches_;
  std::vector<std::optional<T>> values_;
  std::size_t most_, next_ = 0, running_ = 0, ended_ = 0;
  std::optional<Failure> failure_;
};

// The first racer to end, in the order named, decides; the others are let go.
template <class T>
class Race final : public Branches {
 public:
  explicit Race(std::vector<Racer<T>> racers) : racers_(std::move(racers)) {}
  [[nodiscard]] const Failure* uncaught() const override { return failure_ ? &*failure_ : nullptr; }
  Won<T> await_resume() { return std::move(*won_); }
  bool branch_ended(PromiseBase& branch) override {
    for (auto& r : racers_) {
      if (&r.run.promise() == &branch) return decide(r);
    }
    return false;
  }

 private:
  bool begin() override {
    for (auto& r : racers_) {
      start(r.run.promise(), this);
      if (r.run.promise().ended()) return decide(r);
    }
    return false;
  }
  bool decide(Racer<T>& r) {
    auto& p = r.run.promise();
    if (p.failure()) {
      failure_ = p.failure();
    } else {
      won_ = Won<T>{r.name, p.take()};
    }
    for (auto& other : racers_) other.run.drop();
    return true;
  }

  std::vector<Racer<T>> racers_;
  std::optional<Won<T>> won_;
  std::optional<Failure> failure_;
};

template <class T>
Flow<std::vector<T>> all_of(std::vector<Flow<T>> branches, std::size_t most) {
  All<T> all(std::move(branches), most);
  co_return co_await all;
}
template <class T>
Flow<Won<T>> race_of(std::vector<Racer<T>> racers) {
  Race<T> race(std::move(racers));
  co_return co_await race;
}

}  // namespace detail

// What a durable function asks for its steps.
class Context {
 public:
  explicit Context(detail::Run& run) : run_(run) {}
  Context(const Context&) = delete;
  Context& operator=(const Context&) = delete;

  // Calls a tool with `with`, an object; gives its result's content.
  Step call(std::string tool, Value with);
  // Calls an op of a module the director carries; gives its output.
  Step op(std::string module, std::string op, Value with);
  // Starts a run of `director`, the version of `hash` when one is named;
  // gives its output.
  Step child(std::string director, Value with, std::optional<std::string> hash = std::nullopt);
  // Asks a model about a text; gives the text of its turn.
  Step prompt(Source source, std::string instructions, std::string_view about);
  // Asks a person; gives the whole answer, a denial too (see `approved`).
  Step gate(GateType type, std::optional<Value> request = std::nullopt);
  // Waits for a signal of this name, and with this correlation id; gives its
  // payload.
  Step signal(std::string name, std::optional<std::string> correlation_id = std::nullopt);
  // Takes the first message no step has taken; gives its content, else its
  // payload.
  Step message();
  // Takes the first input of this kind (`input.payments:receipt`) no step has
  // taken; gives its data.
  Step input(std::string kind);
  Step sleep(std::int64_t ms);
  Step until(std::string iso_time);
  // The time of the event decided on, an IsoTime: the one clock a function
  // may read.
  Step now();
  // Takes back a step this function no longer waits for, and waits until that
  // is done: makes the undo it was begun with, unless it owes none, and gives
  // what the undo gave, or null. `step` is the step's id, which is its name
  // where a log can hold that (step_id), numbered when it came again. What was
  // taken back so is not undone again when the function fails later.
  Step undo(std::string step);

  // Runs the branches at once, or at most `most` of them; gives their values
  // in the order given. The first to fail fails it, and lets go the rest.
  template <class T>
  Flow<std::vector<T>> all(std::vector<Flow<T>> branches, std::size_t most = kNoLimit) {
    return detail::all_of(std::move(branches), most);
  }
  template <class... Branch>
    requires(sizeof...(Branch) > 0 && (std::is_constructible_v<Flow<Value>, Branch> && ...))
  Flow<std::vector<Value>> all(Branch... branches) {
    std::vector<Flow<Value>> list;
    list.reserve(sizeof...(Branch));
    (list.emplace_back(std::move(branches)), ...);
    return detail::all_of(std::move(list), kNoLimit);
  }
  // Runs the racers at once: the first to end wins, or fails the race, and
  // the rest are let go.
  template <class T>
  Flow<Won<T>> race(std::vector<Racer<T>> racers) {
    return detail::race_of(std::move(racers));
  }
  template <class T, class... More>
  Flow<Won<T>> race(Racer<T> first, More... more) {
    std::vector<Racer<T>> list;
    list.reserve(1 + sizeof...(More));
    list.push_back(std::move(first));
    (list.push_back(std::move(more)), ...);
    return detail::race_of(std::move(list));
  }

  // Runs a flow from a destructor, to its first step at most: code that runs
  // because its branch was let go begins none.
  template <class T>
  void clean_up(Flow<T> flow) {
    bool before = mute(true);
    detail::start(flow.promise(), nullptr);
    flow.drop();
    mute(before);
  }

 private:
  // Answers how it was: one clean-up may let go of another's branch.
  bool mute(bool on);
  detail::Run& run_;
};

// Whether a gate's answer approves.
[[nodiscard]] bool approved(const Value& answer);

using Function = std::function<Flow<Value>(Context&, Value input)>;

struct DirectorOptions {
  std::string ref;
  // Another whenever the function may do otherwise: a run is parked by a
  // change it does not fit, and tried again once the hash is another.
  std::string hash;
  Function function;
  std::vector<const Module*> modules{};  // beside `durable`, those its ops and inputs are of
  // The directors held with it, which are then all it may start: a child of
  // another name is refused. None at all leaves it to the node to judge.
  std::optional<std::vector<Director*>> children{};
};

// A durable function as a director: what an executor runs.
class DurableDirector final : public Director {
 public:
  explicit DurableDirector(DirectorOptions options);
  [[nodiscard]] std::string_view ref() const override { return options_.ref; }
  [[nodiscard]] std::string_view hash() const override { return options_.hash; }
  [[nodiscard]] std::span<Director* const> directors() const override {
    return options_.children ? std::span<Director* const>(*options_.children) : std::span<Director* const>();
  }
  [[nodiscard]] Modules modules() const override { return modules_; }
  Decision decide(const RunState& state, const Cause& cause) override;

 private:
  DirectorOptions options_;
  std::vector<const Module*> modules_;
};

// The module a durable function's run declares, version 1: held by whoever
// reads one.
[[nodiscard]] const Module& module();

// The id of the first step of this name.
[[nodiscard]] std::string step_id(std::string_view name);

enum class Phase : std::uint8_t { running, parked, undoing, ended };
[[nodiscard]] std::string_view to_string(Phase p);

// Why a run is parked: how the function no longer fits its log.
struct Problem {
  std::string why;
  std::optional<std::string> step{};
};

// Where a durable function's run stands, told from its log alone. A step is
// named by its id.
struct Reading {
  Phase phase = Phase::running;
  std::optional<Problem> problem{};       // of a parked run
  Value error{};                          // the Failure the function ended with, or empty
  std::vector<std::string> waiting{};     // the steps the run waits for
  std::vector<std::string> owed{};        // the steps whose effect may stand, for a person to undo once it ended
  std::vector<std::string> unanswered{};  // the settled steps a call or child of which has not ended
  std::vector<std::string> unread{};   // the steps whose record is absent or unreadable, in no other list but `doubted`
  std::vector<std::string> doubted{};  // the steps an attempt of which may have had its effect, though it failed
};

// Reads a run's log, from its first event. Fails with the code
// `no-durable-module` for a run that is no durable function's,
// `module-version` for one of another version, and `unread` where an event of
// the module is absent or lacks a field read from it, since nothing can then
// be told from the rest.
[[nodiscard]] Result<Reading, Failure> read(std::span<const Event> log);

}  // namespace corbits::durable
