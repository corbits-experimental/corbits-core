// The body as a Core worker: it claims the runs of its own pool (each a
// child run the mind started: a face, a line to say, a screen, a gate's
// prompt), runs each with the spike's executor through the hub's ports,
// and does the work through a tools port that drives the UI and the
// speaker. Beside its executor credential it holds a principal credential,
// with which it tells the mind it woke or was shaken, answers a gate, and
// hands the mind what the person said, as the person.
//
// Every call to the hub is made on the link's own thread, which owns the
// executor; the UI's thread never waits on the network. What the link has
// for the UI (a child's work, the hub lost or back) is handed to the UI's
// thread and done in `tick`, the only place the link touches the UI or the
// speaker; what the UI has for the hub (a tap, a wake, a line ended) is
// handed the other way.
#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>

#include "http.hpp"
#include "ui.hpp"
#include "voice.hpp"

namespace pip {

struct LinkOptions {
  std::string mind_run;
  std::string body;
  std::string executor_token;
  std::string principal_token;
  // Drawn at boot from the host's random number generator: what makes this
  // boot's event and input ids its own, where a clock that starts from zero
  // at every boot would repeat the last boot's.
  std::string nonce;
  // Whether the host's clock is set (an emulator's is the laptop's); a
  // device's events carry the hub's time, read from its answers.
  bool real_time = false;
  // Short, so the node finds a dead body's child unserved soon after.
  std::uint32_t lease_ttl_ms = 1000;
  std::size_t max_runs = 4;
  std::uint64_t poll_ms = 150;
};

// The connections to the hub at `url`, shared by both credentials, the
// speaker's range reads and the recording's put; or why there can be none
// (an endpoint the transport rule refuses, a scheme the body cannot speak).
// `insecure`: plain http to a hub off loopback, a device on the LAN, whose
// tokens cross it readable until it speaks TLS.
corbits::Result<std::shared_ptr<corbits::http::Connections>, corbits::Failure> connect_to(std::string_view url, bool insecure);

class Link {
 public:
  // Starts the link's thread; the speaker reads its lines over
  // `connections` too.
  Link(LinkOptions options, std::shared_ptr<corbits::http::Connections> connections, Ui& ui, Speaker& speaker);
  ~Link();
  Link(const Link&) = delete;
  Link& operator=(const Link&) = delete;

  // On the UI's thread, every frame: does what the link handed it, and
  // settles the work that is due. Never waits on the network.
  void tick(std::uint32_t now);
  // Tells the mind the body woke: the first time, then at most once a
  // minute (link.cpp, kWakeEveryMs).
  void wake();
  void shake();
  // The person's answer to the gate this body asks. The gate's child is
  // completed first and the answer sent once it has ended, so the mind,
  // which withdraws a gate's question from a body when the gate is
  // answered (mind/companion.ts), finds this one already done.
  void answer(const std::string& run_id, const std::string& gate_id, bool approved);
  void tell(const std::string& text);
  // What the person says, a WAV file, as it is said: put into the mind's
  // run as bytes on a thread of its own, then handed to the mind as the
  // person's message once the put is answered.
  void hear(std::shared_ptr<Utterance> said);
  // What the body knows of its hub: searching until a call is answered,
  // then connected, or lost once calls have failed for a while.
  [[nodiscard]] Net net() const;

  struct State;

 private:
  std::unique_ptr<State> state_;
};

}  // namespace pip
