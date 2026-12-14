// IMA ADPCM in a WAV file, as the mind makes Pip's speech (ffmpeg's
// adpcm_ima_wav): mono, 16 kHz, 4 bits a sample, in blocks of 256 bytes. A
// block opens with its first sample and step index (4 bytes) and holds 505
// samples, so a reader decodes it alone: a device with little room keeps one
// range of blocks and the samples of one block, never the line whole.
// Device code: no allocation, no I/O.
#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <optional>
#include <span>

namespace pip::adpcm {

// What a WAV file's head says of its sound, and where its samples start.
struct Format {
  std::uint16_t block_align = 0;
  std::uint32_t sample_rate = 0;
  std::size_t data_offset = 0;
  std::uint32_t data_size = 0;
  // Samples a whole block decodes to.
  [[nodiscard]] std::size_t block_samples() const { return block_align < 4 ? 0 : 1 + (block_align - 4u) * 2u; }
};

inline std::uint32_t le32(const std::uint8_t* p) {
  return p[0] | (p[1] << 8) | (p[2] << 16) | (static_cast<std::uint32_t>(p[3]) << 24);
}
inline std::uint16_t le16(const std::uint8_t* p) { return static_cast<std::uint16_t>(p[0] | (p[1] << 8)); }

// The format of a RIFF/WAVE file of mono IMA ADPCM (format tag 0x11), read
// from its first bytes; nullopt when they are not one, or do not reach its
// `data` chunk.
inline std::optional<Format> read_format(std::span<const std::uint8_t> head) {
  if (head.size() < 12 || std::memcmp(head.data(), "RIFF", 4) != 0 || std::memcmp(head.data() + 8, "WAVE", 4) != 0) {
    return std::nullopt;
  }
  Format f;
  bool fmt = false;
  for (std::size_t at = 12; at + 8 <= head.size();) {
    const std::uint8_t* chunk = head.data() + at;
    std::uint32_t size = le32(chunk + 4);
    if (std::memcmp(chunk, "fmt ", 4) == 0 && at + 8 + 16 <= head.size()) {
      if (le16(chunk + 8) != 0x11 || le16(chunk + 10) != 1 || le16(chunk + 22) != 4) return std::nullopt;
      f.sample_rate = le32(chunk + 12);
      f.block_align = le16(chunk + 20);
      fmt = true;
    } else if (std::memcmp(chunk, "data", 4) == 0) {
      if (!fmt || f.block_align < 5) return std::nullopt;
      f.data_offset = at + 8;
      f.data_size = size;
      return f;
    }
    at += 8 + size + (size & 1);
  }
  return std::nullopt;
}

namespace detail {
inline constexpr std::int16_t kSteps[89] = {
    7,     8,     9,     10,    11,    12,    13,    14,    16,    17,    19,    21,    23,    25,    28,
    31,    34,    37,    41,    45,    50,    55,    60,    66,    73,    80,    88,    97,    107,   118,
    130,   143,   157,   173,   190,   209,   230,   253,   279,   307,   337,   371,   408,   449,   494,
    544,   598,   658,   724,   796,   876,   963,   1060,  1166,  1282,  1411,  1552,  1707,  1878,  2066,
    2272,  2499,  2749,  3024,  3327,  3660,  4026,  4428,  4871,  5358,  5894,  6484,  7132,  7845,  8630,
    9493,  10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767};
inline constexpr std::int8_t kIndex[16] = {-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8};

inline std::int16_t step(int nibble, int& predictor, int& index) {
  int s = kSteps[index];
  int diff = s >> 3;
  if (nibble & 1) diff += s >> 2;
  if (nibble & 2) diff += s >> 1;
  if (nibble & 4) diff += s;
  predictor += (nibble & 8) ? -diff : diff;
  predictor = predictor < -32768 ? -32768 : predictor > 32767 ? 32767 : predictor;
  index += kIndex[nibble];
  index = index < 0 ? 0 : index > 88 ? 88 : index;
  return static_cast<std::int16_t>(predictor);
}
}  // namespace detail

// Decodes one block (a whole one, or the shorter last one of a file) into
// `out`, which holds at least `Format::block_samples()`; answers how many
// samples it wrote.
inline std::size_t decode_block(std::span<const std::uint8_t> block, std::span<std::int16_t> out) {
  if (block.size() < 4 || out.empty()) return 0;
  int predictor = static_cast<std::int16_t>(le16(block.data()));
  int index = block[2] > 88 ? 88 : block[2];
  std::size_t n = 0;
  out[n++] = static_cast<std::int16_t>(predictor);
  for (std::size_t i = 4; i < block.size() && n + 1 < out.size(); ++i) {
    out[n++] = detail::step(block[i] & 0x0F, predictor, index);
    out[n++] = detail::step(block[i] >> 4, predictor, index);
  }
  return n;
}

}  // namespace pip::adpcm
