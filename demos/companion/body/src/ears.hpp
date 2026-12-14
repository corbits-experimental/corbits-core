// The talk key. The body records from the moment it goes down, so the
// first words are not lost to the time it takes to tell a hold from a tap;
// held past that, the recording goes to the mind as the person speaking,
// its first part first, and on letting go the mind hears the rest; let go
// before, it was a tap and the recording is dropped unsent. Pip is quiet
// while the key is down; a Core2 records and plays through one codec,
// never both at once, so it could not be otherwise there.
#pragma once

#include <cstdio>
#include <memory>

#include "link.hpp"
#include "ui.hpp"
#include "voice.hpp"

namespace pip {

class Ears {
 public:
  void down(Ui& ui, Speaker& speaker) {
    if (!BODY_MIC || recorder_.recording()) return;
    speaker.hush(true);
    ui.spoken();
    said_ = std::make_shared<Utterance>();
    if (!recorder_.start(said_)) {
      said_.reset();
      speaker.hush(false);
    }
  }
  void hold(Ui& ui, Speaker& speaker, Link& link) {
    if (!BODY_MIC) {
      refuse(ui, speaker);
      return;
    }
    if (!said_) {
      ui.note("I can't hear: no microphone.", "puzzled");
      speaker.chime(Moment::trouble);
      std::printf("listen-failed no input device\n");
      std::fflush(stdout);
      return;
    }
    ui.local("listening");
    link.hear(said_);
  }
  // Let go: `held` past the threshold, or a tap.
  void up(Ui& ui, Speaker& speaker, bool held) {
    if (!recorder_.recording()) return;
    speaker.hush(false);
    if (held) {
      ui.local("thinking");
      recorder_.stop();
    } else {
      recorder_.discard();
    }
    said_.reset();
  }
  static void refuse(Ui& ui, Speaker& speaker) {
    ui.note("I have no microphone. Type to me on the laptop!", "puzzled");
    speaker.chime(Moment::trouble);
    std::printf("listen-refused no microphone\n");
    std::fflush(stdout);
  }

 private:
  Recorder recorder_;
  std::shared_ptr<Utterance> said_;
};

}  // namespace pip
