// Pip's voice and ears, through the body's sound (sound.hpp).
//
// The speaker plays the lines the mind sends, one at a time in the order
// they came: a line's sound is a blob of its child run, IMA ADPCM in WAV
// (adpcm.hpp), read range by range over the binding's `blobs.get` on a
// thread of its own, decoded a block at a time into a ring the audio
// device drains. What it holds of a line at once is bounded: one range
// (kRangeBytes), the ring (kRingSamples) and the HTTP client's receive
// buffer, never the line whole. On the emulator it can write what it
// played to a WAV file.
//
// Beside Pip's lines the speaker plays the body's own sounds, one for each
// moment worth a sound (kChimes in voice.cpp), read in place from the
// program: speech cuts a sound short and is never held back for one, a
// sound asked for while Pip speaks waits for the line to end, the talk key
// cuts everything, and no sound plays again within 2 s of itself.
//
// The recorder takes what the person says while they hold the talk key,
// from the microphone (16 kHz mono), or a WAV file standing in for it,
// into an utterance a put sends as it is said.
#pragma once

#include <array>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <string>
#include <thread>
#include <vector>

#include "http.hpp"
#include "sound.hpp"

namespace pip {

inline constexpr std::uint32_t kSampleRate = sound::kRate;
// A range: sixteen 256-byte blocks, about half a second of speech.
inline constexpr std::size_t kRangeBytes = 4096;
// The ring between the decoder and the device: half a second.
inline constexpr std::size_t kRingSamples = 8192;

// A line to play: the call that asked for it, the child run whose blob holds
// its sound, and what to show while it plays.
struct Line {
  std::uint64_t call = 0;
  std::string run_id;
  std::string blob;
  std::uint64_t size = 0;
  std::string text;
  std::string expression;
};

// The moments the body marks with a sound of its own.
enum class Moment : std::uint8_t {
  powered_on,  // once a power-on
  woken,       // picked up, or woken by its key
  asked,       // a gate opened
  finished,    // a task of the mind's finished
  trouble,     // the hub out of reach, or the body could not do what it was asked
};

// How a line ended: played to its end, or not, and why.
struct Played {
  std::uint64_t call = 0;
  bool ok = false;
  std::string why;
};

// One thread's: the UI's.
class Speaker {
 public:
  // `dump_dir`, when given, gets a WAV file of each line as played.
  Speaker(std::string body, std::optional<std::string> dump_dir);
  ~Speaker();
  Speaker(const Speaker&) = delete;
  Speaker& operator=(const Speaker&) = delete;

  // Where the lines' blobs are read from, under the body's executor
  // credential: the hub, once the body has a link to it.
  void read_from(intx::http::Hub hub);
  void enqueue(Line line);
  // Stops the line at once if it plays, or drops it if it waits: it ends
  // with `why`.
  void cancel(std::uint64_t call, const std::string& why);
  // Every line, playing or waiting, and the body's own sound.
  void cancel_all(const std::string& why);
  // While the person speaks, Pip does not: every line cut, and each that
  // comes until they are done fails at once.
  void hush(bool hushed) {
    if (hushed) cancel_all("the person spoke over it");
    hushed_ = hushed;
  }
  // The body's sound for `moment`, now or once the line that sounds ends;
  // printed as `sound NAME` as it starts.
  void chime(Moment moment);
  // Starts the next line when none plays, and ends the one that finished.
  // Answers the line that started, so the bubble can show it.
  std::optional<Line> tick();
  // The lines that ended since last asked.
  std::vector<Played> take_ended();
  [[nodiscard]] bool playing() const { return current_ != nullptr; }
  // No line plays and none waits.
  [[nodiscard]] bool idle() const { return !current_ && waiting_.empty(); }
  // How loud Pip's line played since this was last asked, 0 to 1: its RMS
  // against a loud stretch of speech.
  float level();

 private:
  struct Playing;
  struct Chiming;
  static void pull(void* self, std::int16_t* out, std::size_t want);
  void start_chime(Moment moment);
  void fetch(Playing& p);
  void finish(bool ok, const std::string& why);

  std::optional<intx::http::Hub> hub_;
  std::string body_;
  std::optional<std::string> dump_dir_;
  sound::Output output_;
  std::deque<Line> waiting_;
  std::unique_ptr<Playing> current_;
  bool hushed_ = false;
  std::vector<Played> ended_;
  // The body's own sound as it plays, under the output's lock; one asked
  // for while a line sounds; and when each last started.
  std::unique_ptr<Chiming> chiming_;
  // The line's samples played since `level` was asked, under the output's
  // lock.
  double energy_ = 0;
  std::size_t counted_ = 0;
  std::optional<Moment> held_;
  std::array<std::int64_t, 5> chimed_ms_{};
};

// What the person says, as it is said: the recorder, or a WAV file standing
// in for the microphone, writes it on one thread, and the put that sends it
// to the mind's run takes it on another, a piece at a time. It holds only
// what was written and not yet sent, so a recording is never held whole; a
// writer that would hold more than kHeldBytes, a hub taking it too slowly,
// abandons it, and the hub keeps nothing.
class Utterance {
 public:
  // False once it was abandoned or ended.
  bool write(std::span<const std::uint8_t> bytes);
  // Its last byte was written.
  void end();
  void abandon();
  // On the put's thread: the next piece, waiting for one; empty at the end,
  // nullopt once abandoned. The piece before it was sent.
  std::optional<std::vector<std::uint8_t>> take();
  // The most bytes it held at once, the piece being sent among them.
  [[nodiscard]] std::size_t peak() const;
  // Its writer is done with it: it ended, or was abandoned.
  [[nodiscard]] bool over() const {
    std::lock_guard guard(lock_);
    return ended_ || abandoned_;
  }

 private:
  bool held(std::size_t more);
  mutable std::mutex lock_;
  std::condition_variable ready_;
  std::deque<std::vector<std::uint8_t>> pieces_;
  std::size_t waiting_ = 0;
  std::size_t sending_ = 0;
  std::size_t peak_ = 0;
  bool ended_ = false;
  bool abandoned_ = false;
};

// What an utterance may hold unsent: two seconds of speech.
inline constexpr std::size_t kHeldBytes = 64 * 1024;

class Recorder {
 public:
  // Starts taking the microphone's sound into `said`, as a WAV file whose
  // length is not known until the key is let go; false when there is no
  // microphone.
  bool start(std::shared_ptr<Utterance> said);
  // Stops, and ends what it wrote.
  void stop();
  // Stops, and abandons what it wrote: the key was tapped, not held.
  void discard();
  [[nodiscard]] bool recording() const { return input_.opened(); }
  // A 16 kHz mono 16-bit PCM WAV file said into `said` on `saying`, a
  // piece at a time at the pace it plays, as if it were being said; false,
  // and nothing said, when it is no such file.
  static bool say_file(const std::string& path, std::shared_ptr<Utterance> said, std::thread& saying);

 private:
  static void push(void* self, const std::int16_t* in, std::size_t n);
  sound::Input input_;
  std::shared_ptr<Utterance> said_;
  // Taken on the input's thread, so the talk key held too long ends.
  std::size_t samples_ = 0;
  // How loud what it heard was, said in the log when it stops, so a quiet
  // or clipped microphone shows without the recording leaving the body.
  double sum_ = 0, energy_ = 0;
  int peak_ = 0;
  std::size_t put_ = 0;
};

}  // namespace pip
