#include "voice.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <limits>

#include "adpcm.hpp"
#include "body_sounds.h"

namespace pip {
namespace {

// The longest block a line may use; ffmpeg's is 256 bytes.
constexpr std::size_t kMaxBlockAlign = 512;
constexpr std::size_t kMaxBlockSamples = 1 + (kMaxBlockAlign - 4) * 2;
// The longest the person may hold the talk key: 15 s, 480 KB of samples,
// sent as they come.
constexpr std::size_t kMaxRecordSamples = 15 * kSampleRate;

// The body's sound for each moment, built into the program (sounds.py).
struct Chime {
  Moment moment;
  std::string_view name;
  std::span<const std::uint8_t> wav;
};

constexpr std::array<Chime, 5> kChimes = {{
    {Moment::powered_on, "startup", sounds::startup},
    {Moment::woken, "ding", sounds::ding},
    {Moment::asked, "chimes", sounds::chimes},
    {Moment::finished, "tada", sounds::tada},
    {Moment::trouble, "chord", sounds::chord},
}};

// Read by its moment's place.
static_assert([] {
  for (std::size_t i = 0; i < kChimes.size(); ++i) {
    if (static_cast<std::size_t>(kChimes[i].moment) != i) return false;
  }
  return true;
}());

// Speech whose RMS is this loud moves Pip as far as a level of 1. In
// Fred's voice (mind/config.ts, VOICE) a tenth of a second of speech is
// about 3300 at the middle and 4200 at the loudest tenth, so most of a
// line talks and its loudest parts open wide.
constexpr double kLoudRms = 5500;

// How long a sound waits before it may play again.
constexpr std::int64_t kChimeAgainMs = 2000;

std::int64_t steady_ms() {
  auto now = std::chrono::steady_clock::now().time_since_epoch();
  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

std::int64_t wall_ms() {
  auto now = std::chrono::system_clock::now().time_since_epoch();
  return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
}

void put16(std::uint8_t* p, std::uint16_t v) {
  p[0] = static_cast<std::uint8_t>(v);
  p[1] = static_cast<std::uint8_t>(v >> 8);
}
void put32(std::uint8_t* p, std::uint32_t v) {
  for (int i = 0; i < 4; ++i) p[i] = static_cast<std::uint8_t>(v >> (8 * i));
}

// A WAV length a writer does not know yet: read to the end of the file.
constexpr std::uint32_t kUnsized = 0xFFFFFFFF;

// The 44-byte head of a mono 16-bit PCM WAV file of `samples` samples, or
// of a length not known (kUnsized).
std::array<std::uint8_t, 44> pcm_head(std::uint32_t samples, std::uint32_t rate) {
  std::uint32_t data = samples == kUnsized ? kUnsized : samples * 2;
  std::array<std::uint8_t, 44> h{};
  std::memcpy(h.data(), "RIFF", 4);
  put32(h.data() + 4, samples == kUnsized ? kUnsized : 36 + data);
  std::memcpy(h.data() + 8, "WAVEfmt ", 8);
  put32(h.data() + 16, 16);
  put16(h.data() + 20, 1);
  put16(h.data() + 22, 1);
  put32(h.data() + 24, rate);
  put32(h.data() + 28, rate * 2);
  put16(h.data() + 32, 2);
  put16(h.data() + 34, 16);
  std::memcpy(h.data() + 36, "data", 4);
  put32(h.data() + 40, data);
  return h;
}

}  // namespace

// The line that plays: the ring the decoder fills and the output drains,
// one writer and one reader, so two counters are all they share.
struct Speaker::Playing {
  Line line;
  std::array<std::int16_t, kRingSamples> ring{};
  std::atomic<std::size_t> written{0};
  std::atomic<std::size_t> read{0};
  std::atomic<bool> stop{false};
  std::atomic<bool> fetched{false};
  std::string error;  // the fetch's, set before `fetched`
  std::atomic<std::int64_t> first_sound_ms{0};
  // From the line's turn to its first sound, the reading of its first
  // range among it.
  std::int64_t started_ms = 0;
  std::atomic<std::int64_t> waited_ms{0};
  bool told_sound = false;
  std::size_t ranges = 0;
  std::size_t most_queued = 0;
  std::FILE* dump = nullptr;
  std::uint32_t dumped = 0;
  std::thread thread;
};

// The body's own sound as it plays: its blocks read where the program
// holds them, one decoded at a time.
struct Speaker::Chiming {
  std::span<const std::uint8_t> blocks;
  std::size_t align = 0;
  std::size_t at = 0;
  std::array<std::int16_t, kMaxBlockSamples> block{};
  std::size_t decoded = 0, taken = 0;
  bool on = false;

  // Up to `want` samples into `out`; how many it had.
  std::size_t take(std::int16_t* out, std::size_t want) {
    std::size_t n = 0;
    while (n < want) {
      if (taken == decoded) {
        if (at >= blocks.size()) {
          on = false;
          break;
        }
        auto length = std::min(align, blocks.size() - at);
        decoded = adpcm::decode_block(blocks.subspan(at, length), block);
        taken = 0;
        at += length;
        continue;
      }
      auto count = std::min(want - n, decoded - taken);
      std::copy_n(block.data() + taken, count, out + n);
      taken += count;
      n += count;
    }
    return n;
  }
};

Speaker::Speaker(std::string body, std::optional<std::string> dump_dir)
    : body_(std::move(body)), dump_dir_(std::move(dump_dir)), chiming_(std::make_unique<Chiming>()) {
  chimed_ms_.fill(std::numeric_limits<std::int64_t>::min() / 2);
  if (!output_.open(&Speaker::pull, this)) {
    std::fprintf(stderr, "%s: nothing to speak through\n", body_.c_str());
    return;
  }
  auto name = output_.name();
  std::fprintf(stderr, "%s: speaking through %.*s audio\n", body_.c_str(), static_cast<int>(name.size()), name.data());
}

Speaker::~Speaker() {
  cancel_all("the body stopped");
  output_.close();
}

void Speaker::read_from(intx::http::Hub hub) { hub_ = std::move(hub); }

void Speaker::enqueue(Line line) {
  if (hushed_) {
    ended_.push_back({line.call, false, "the person is speaking"});
    return;
  }
  // With nothing to play through, the line fails at once rather than wait
  // for a device that will never pull it.
  if (!output_.opened()) {
    ended_.push_back({line.call, false, "this body has no audio device"});
    return;
  }
  if (!hub_) {
    ended_.push_back({line.call, false, "this body has no hub to read the line from"});
    return;
  }
  waiting_.push_back(std::move(line));
}

void Speaker::cancel(std::uint64_t call, const std::string& why) {
  if (current_ && current_->line.call == call) {
    finish(false, why);
    return;
  }
  auto at = std::find_if(waiting_.begin(), waiting_.end(), [call](const Line& l) { return l.call == call; });
  if (at == waiting_.end()) return;
  ended_.push_back({call, false, why});
  waiting_.erase(at);
}

void Speaker::cancel_all(const std::string& why) {
  if (current_) finish(false, why);
  for (const auto& line : waiting_) ended_.push_back({line.call, false, why});
  waiting_.clear();
  held_.reset();
  output_.lock();
  chiming_->on = false;
  output_.unlock();
}

void Speaker::chime(Moment moment) {
  // Pip's line is never talked over: the sound waits for it to end.
  if (current_ && current_->first_sound_ms.load() != 0) {
    held_ = moment;
    return;
  }
  start_chime(moment);
}

void Speaker::start_chime(Moment moment) {
  const auto& chime = kChimes[static_cast<std::size_t>(moment)];
  auto& last = chimed_ms_[static_cast<std::size_t>(moment)];
  auto now = steady_ms();
  if (!output_.opened() || now - last < kChimeAgainMs) return;
  auto format = adpcm::read_format(chime.wav);
  if (!format || format->block_align > kMaxBlockAlign || format->sample_rate != kSampleRate) return;
  auto end = std::min<std::size_t>(format->data_offset + format->data_size, chime.wav.size());
  last = now;
  output_.lock();
  auto& c = *chiming_;
  c.blocks = chime.wav.subspan(format->data_offset, end - format->data_offset);
  c.align = format->block_align;
  c.at = c.decoded = c.taken = 0;
  c.on = true;
  output_.unlock();
  std::printf("sound %.*s\n", static_cast<int>(chime.name.size()), chime.name.data());
  std::fflush(stdout);
}

std::vector<Played> Speaker::take_ended() { return std::exchange(ended_, {}); }

float Speaker::level() {
  output_.lock();
  double energy = std::exchange(energy_, 0);
  std::size_t counted = std::exchange(counted_, 0);
  output_.unlock();
  if (counted == 0) return 0;
  return static_cast<float>(std::min(1.0, std::sqrt(energy / static_cast<double>(counted)) / kLoudRms));
}

std::optional<Line> Speaker::tick() {
  if (held_ && !(current_ && current_->first_sound_ms.load() != 0)) {
    start_chime(*held_);
    held_.reset();
  }
  if (current_) {
    auto& p = *current_;
    auto sound = p.first_sound_ms.load();
    if (sound != 0 && !p.told_sound) {
      p.told_sound = true;
      std::printf("sound %s %lld after %lld ms\n", p.line.run_id.c_str(), static_cast<long long>(sound),
                  static_cast<long long>(p.waited_ms.load()));
      std::fflush(stdout);
    }
    if (p.fetched.load() && p.read.load() == p.written.load()) {
      bool failed = !p.error.empty();
      finish(!failed, p.error);
      if (failed) chime(Moment::trouble);
    }
    return std::nullopt;
  }
  if (waiting_.empty()) return std::nullopt;
  auto next = std::make_unique<Playing>();
  next->line = std::move(waiting_.front());
  waiting_.pop_front();
  if (dump_dir_) {
    auto path = *dump_dir_ + "/" + body_ + "-" + next->line.run_id + ".wav";
    next->dump = std::fopen(path.c_str(), "wb");
    if (next->dump) {
      auto head = pcm_head(0, kSampleRate);
      std::fwrite(head.data(), 1, head.size(), next->dump);
    }
  }
  Line started = next->line;
  Playing* p = next.get();
  p->started_ms = steady_ms();
  output_.lock();
  current_ = std::move(next);
  output_.unlock();
  p->thread = std::thread([this, p] { fetch(*p); });
  return started;
}

void Speaker::finish(bool ok, const std::string& why) {
  auto& p = *current_;
  p.stop = true;
  if (p.thread.joinable()) p.thread.join();
  output_.lock();
  auto done = std::move(current_);
  output_.unlock();
  if (done->dump) {
    auto head = pcm_head(done->dumped, kSampleRate);
    std::fseek(done->dump, 0, SEEK_SET);
    std::fwrite(head.data(), 1, head.size(), done->dump);
    std::fclose(done->dump);
  }
  // What the body held of the line at most: the range, the ring as full as
  // it got, and the HTTP client's receive buffer.
  auto held = kRangeBytes + done->most_queued * sizeof(std::int16_t) + 2048;
  std::printf("%s %s %llu bytes in %zu ranges, %u samples, held %zu bytes%s%s\n", ok ? "played" : "cut",
              done->line.run_id.c_str(), static_cast<unsigned long long>(done->line.size), done->ranges, done->dumped,
              held, ok ? "" : ": ", ok ? "" : why.c_str());
  std::fflush(stdout);
  ended_.push_back({done->line.call, ok, why});
}

// On the fetch thread: the line's blob, range by range, each range's whole
// blocks decoded into the ring as it has room.
void Speaker::fetch(Playing& p) {
  std::array<std::uint8_t, kRangeBytes> range{};
  std::array<std::int16_t, kMaxBlockSamples> block{};
  std::optional<adpcm::Format> format;
  std::uint64_t offset = 0;  // where the next range starts in the content
  std::uint64_t end = 0;     // where the samples end
  auto push = [&](std::span<const std::int16_t> samples) {
    while (!p.stop) {
      std::size_t queued = p.written.load() - p.read.load();
      if (kRingSamples - queued >= samples.size()) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    if (p.stop) return;
    std::size_t at = p.written.load();
    for (std::size_t i = 0; i < samples.size(); ++i) p.ring[(at + i) % kRingSamples] = samples[i];
    p.written.store(at + samples.size());
    p.most_queued = std::max(p.most_queued, at + samples.size() - p.read.load());
  };
  while (!p.stop) {
    auto got = intx::http::get_blob(*hub_, p.line.run_id, p.line.blob, offset, range);
    if (!got) {
      p.error = got.error().code.value_or("unavailable") + ": " + got.error().message;
      break;
    }
    if (++p.ranges == 1) sound::mark("during a ranged blob read");
    std::span<const std::uint8_t> bytes(range.data(), got->length);
    std::uint64_t next = offset;
    if (!format) {
      format = adpcm::read_format(bytes);
      if (!format || format->block_align > kMaxBlockAlign || format->sample_rate != kSampleRate) {
        p.error = "the line's sound is not mono 16 kHz IMA ADPCM in WAV, in blocks of at most 512 bytes";
        break;
      }
      next = format->data_offset;
      end = std::min<std::uint64_t>(format->data_offset + format->data_size, got->size);
    }
    // Whole blocks only: one cut by the range's end is read again whole
    // with the next range.
    while (next < end && !p.stop) {
      auto length = static_cast<std::size_t>(std::min<std::uint64_t>(format->block_align, end - next));
      if (next + length > offset + got->length) break;
      auto n = adpcm::decode_block(bytes.subspan(static_cast<std::size_t>(next - offset), length), block);
      push(std::span<const std::int16_t>(block.data(), n));
      next += length;
    }
    if (next >= end || got->length == 0) break;
    offset = next;
  }
  p.fetched = true;
}

// On the output's thread, under its lock: the ring, drained into what the
// output plays, silence where it has nothing.
void Speaker::pull(void* self, std::int16_t* out, std::size_t want) {
  auto& s = *static_cast<Speaker*>(self);
  std::size_t n = 0;
  Playing* p = s.current_.get();
  if (p != nullptr && !p->stop) {
    std::size_t at = p->read.load();
    n = std::min(want, p->written.load() - at);
    for (std::size_t i = 0; i < n; ++i) {
      out[i] = p->ring[(at + i) % kRingSamples];
      s.energy_ += static_cast<double>(out[i]) * out[i];
    }
    s.counted_ += n;
    p->read.store(at + n);
    if (n > 0 && p->first_sound_ms.load() == 0) {
      p->waited_ms = steady_ms() - p->started_ms;
      p->first_sound_ms = wall_ms();
    }
    // The emulator's dump of what it played: desktop only, written where
    // the samples are, as a device would hand them to its DAC.
    if (n > 0 && p->dump) p->dumped += static_cast<std::uint32_t>(std::fwrite(out, sizeof(std::int16_t), n, p->dump));
  }
  // Speech cuts the body's own sound short; with none, the sound plays.
  if (n > 0) {
    s.chiming_->on = false;
  } else if (s.chiming_->on) {
    n = s.chiming_->take(out, want);
  }
  std::fill(out + n, out + want, std::int16_t{0});
}

bool Utterance::held(std::size_t more) {
  peak_ = std::max(peak_, waiting_ + sending_ + more);
  return waiting_ + more <= kHeldBytes;
}

bool Utterance::write(std::span<const std::uint8_t> bytes) {
  {
    std::lock_guard guard(lock_);
    if (ended_ || abandoned_) return false;
    if (!held(bytes.size())) {
      abandoned_ = true;
    } else {
      pieces_.emplace_back(bytes.begin(), bytes.end());
      waiting_ += bytes.size();
    }
  }
  ready_.notify_one();
  return !abandoned_;
}

void Utterance::end() {
  {
    std::lock_guard guard(lock_);
    ended_ = true;
  }
  ready_.notify_one();
}

void Utterance::abandon() {
  {
    std::lock_guard guard(lock_);
    abandoned_ = true;
  }
  ready_.notify_one();
}

std::optional<std::vector<std::uint8_t>> Utterance::take() {
  std::unique_lock guard(lock_);
  sending_ = 0;
  ready_.wait(guard, [this] { return abandoned_ || ended_ || !pieces_.empty(); });
  if (abandoned_) return std::nullopt;
  if (pieces_.empty()) return std::vector<std::uint8_t>{};
  auto piece = std::move(pieces_.front());
  pieces_.pop_front();
  waiting_ -= piece.size();
  sending_ = piece.size();
  return piece;
}

std::size_t Utterance::peak() const {
  std::lock_guard guard(lock_);
  return peak_;
}

bool Recorder::start(std::shared_ptr<Utterance> said) {
  if (input_.opened()) return true;
  said_ = std::move(said);
  samples_ = 0;
  sum_ = energy_ = 0;
  peak_ = 0;
  put_ = 0;
  // Its length is not known until the key is let go: the head says so, and
  // a reader takes the data to the end of the file.
  auto head = pcm_head(kUnsized, kSampleRate);
  if (said_->write(head)) put_ += head.size();
  if (!input_.open(&Recorder::push, this)) {
    said_->abandon();
    said_.reset();
    return false;
  }
  return true;
}

void Recorder::stop() {
  input_.close();
  if (!said_) return;
  said_->end();
  said_.reset();
  double n = samples_ == 0 ? 1 : static_cast<double>(samples_);
  double mean = sum_ / n;
  double rms = std::sqrt(std::max(0.0, energy_ / n - mean * mean));
  std::printf("recorded %u ms, rms %.1f dBFS, peak %d, %u bytes put\n",
              static_cast<unsigned>(samples_ * 1000 / kSampleRate), rms > 0 ? 20 * std::log10(rms / 32768.0) : -120.0,
              peak_, static_cast<unsigned>(put_));
  std::fflush(stdout);
}

void Recorder::discard() {
  input_.close();
  if (!said_) return;
  said_->abandon();
  said_.reset();
  std::printf("recording dropped after %u ms: a tap\n", static_cast<unsigned>(samples_ * 1000 / kSampleRate));
  std::fflush(stdout);
}

void Recorder::push(void* self, const std::int16_t* in, std::size_t count) {
  auto& r = *static_cast<Recorder*>(self);
  auto n = std::min(count, kMaxRecordSamples - r.samples_);
  r.samples_ += n;
  for (std::size_t i = 0; i < n; ++i) {
    r.sum_ += in[i];
    r.energy_ += static_cast<double>(in[i]) * in[i];
    r.peak_ = std::max(r.peak_, std::abs(static_cast<int>(in[i])));
  }
  const auto* bytes = reinterpret_cast<const std::uint8_t*>(in);
  if (n > 0 && r.said_->write(std::span<const std::uint8_t>(bytes, n * sizeof(std::int16_t)))) {
    r.put_ += n * sizeof(std::int16_t);
  }
}

namespace {

// Whether the head of the file `in` reads is 16 kHz mono 16-bit PCM WAV.
bool pcm_wav(std::ifstream& in) {
  std::array<std::uint8_t, 12> riff{};
  if (!in.read(reinterpret_cast<char*>(riff.data()), riff.size())) return false;
  if (std::memcmp(riff.data(), "RIFF", 4) != 0 || std::memcmp(riff.data() + 8, "WAVE", 4) != 0) return false;
  std::array<std::uint8_t, 24> chunk{};
  while (in.read(reinterpret_cast<char*>(chunk.data()), 8)) {
    std::uint32_t size = adpcm::le32(chunk.data() + 4);
    if (std::memcmp(chunk.data(), "fmt ", 4) == 0) {
      if (size < 16 || !in.read(reinterpret_cast<char*>(chunk.data() + 8), 16)) return false;
      const auto* f = chunk.data() + 8;
      return adpcm::le16(f) == 1 && adpcm::le16(f + 2) == 1 && adpcm::le32(f + 4) == kSampleRate &&
             adpcm::le16(f + 14) == 16;
    }
    in.seekg(size + (size & 1), std::ios::cur);
  }
  return false;
}

}  // namespace

bool Recorder::say_file(const std::string& path, std::shared_ptr<Utterance> said, std::thread& saying) {
  std::ifstream in(path, std::ios::binary);
  if (!pcm_wav(in)) return false;
  in.clear();
  in.seekg(0);
  saying = std::thread([in = std::move(in), said = std::move(said)]() mutable {
    // A piece at a time, each when it would have been said: 4 KiB is an
    // eighth of a second of speech.
    std::array<std::uint8_t, 4096> piece{};
    constexpr auto kPerPiece = std::chrono::microseconds(1'000'000 * piece.size() / (kSampleRate * 2));
    auto due = std::chrono::steady_clock::now();
    while (in.read(reinterpret_cast<char*>(piece.data()), piece.size()) || in.gcount() > 0) {
      auto got = static_cast<std::size_t>(in.gcount());
      due += kPerPiece * got / piece.size();
      std::this_thread::sleep_until(due);
      if (!said->write(std::span<const std::uint8_t>(piece.data(), got))) return;
    }
    said->end();
  });
  return true;
}

}  // namespace pip
