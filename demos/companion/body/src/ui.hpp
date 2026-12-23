// What the body shows, and what the person does on it: Pip as the Clippy
// panel (lib/Clippy), its portrait on the left, what it says in the speech
// bubble and the buttons A, B and C along the bottom; beside Pip, in the
// panel's content area, a screen the mind composed or a gate's question,
// drawn with the panel's Win95 widgets. The mind's children reach it
// through `act`; the person's taps and buttons go out through `Actions`,
// which the body's link to the hub supplies.
#pragma once

#include <Clippy.h>
#include <lvgl.h>

#include <array>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "corbits/json.hpp"

namespace pip {

struct Actions {
  std::function<void(const std::string& run_id, const std::string& gate_id, bool approved)> answer;
  std::function<void(const std::string& text)> tell;
  // A gate opened: the person is asked something. A device buzzes; none
  // is needed.
  std::function<void()> alert;
  // How loud Pip's line is now, 0 to 1: what the speaker played since it
  // was last asked.
  std::function<float()> loudness;
  // Button B pressed and let go on the touch screen: talk while it is held.
  // A body without a microphone has none, and B does other work there.
  std::function<void(bool held)> talk;
};

// What the panel's Wi-Fi icon says of the body's link to its mind.
enum class Net : std::uint8_t { lost, searching, connected };

class Ui {
 public:
  Ui(bool touch, Actions actions) : touch_(touch), actions_(std::move(actions)) {}
  void build();
  // A body child's work: `ref` is the director that asked, `args` its
  // input. Answers how long the work takes from now, in ms: a line said
  // takes as long as it is spoken; a gate's question none, as it lasts
  // until the person answers it here (`Actions::answer`) or it is
  // withdrawn.
  std::optional<std::uint32_t> act(std::string_view ref, corbits::json::Value args, std::uint32_t now);
  // Button A, B or C of the body, or a key standing in for one.
  void press(char button);
  // A look the body takes on its own, before the mind answers or without
  // one: asleep, waking, idle, thinking, alarmed, listening.
  void local(std::string_view look);
  // A line said aloud, from the moment its sound starts: the bubble shows it
  // with the line's look, and Pip moves to its sound until `spoken`.
  void speak_line(std::string_view text, std::string_view look);
  // Every line said: Pip stops speaking.
  void spoken();
  // Something the body says of itself, not the mind's: why it cannot listen,
  // that it listens.
  void note(std::string_view text, std::string_view look);
  void online(Net net);
  // The gate this body asks was answered elsewhere, or its question
  // withdrawn: the body learns it as its child's work is called off.
  void withdraw_gate();
  void tick(std::uint32_t now);

  // One part of a composed screen, in the order the mind wrote it.
  struct Block {
    enum class Kind : std::uint8_t { text, number, bar, list, note, icon };
    Kind kind = Kind::text;
    std::string text;  // a text's or a note's words, a number's value
    std::string unit;
    std::string caption;
    bool bold = false;
    int percent = 0;
    std::vector<std::string> items;
    std::string icon;
  };
  struct Choice {
    std::string label;
    std::string say;
    std::string icon;
  };
  struct Screen {
    // The leading text: the screen's title above what follows it, or, over
    // a choice alone, the question Pip asks in its bubble.
    std::string title;
    std::string prompt;
    std::vector<Block> blocks;
    std::vector<Choice> choices;
  };
  struct Gate {
    std::string run, id, title, details;
  };

  // Where the parts of the content go: the panel's layout, and what of a
  // screen it has room for.
  struct Fit {
    clippy::Layout layout = clippy::Layout::Exclusive;
    bool title = false;
    bool framed = false;
    bool options = false;
    int rows = 0;  // a list's rows in view
  };

  // What each of the three buttons does.
  enum class Role : std::uint8_t { none, talk, allow, deny, left, right, close, more, back };

 private:
  void refresh();
  void start_line(std::string_view look, std::string_view text, std::uint32_t dwell_ms);
  void paginate();
  [[nodiscard]] bool line_active() const;
  [[nodiscard]] bool line_kept() const;
  [[nodiscard]] Fit fit(bool bubble) const;
  [[nodiscard]] int height(const Fit& f) const;
  void lay(clippy::Layout layout) const;
  void compose(const Fit& f);
  void compose_gate();
  void set_buttons();
  void report();
  void key(int which);
  void open_screen(corbits::json::Value tree);
  void close_screen();
  void set_look(std::string_view look);
  [[nodiscard]] std::string_view resting() const;
  void rest();
  void open_gate(corbits::json::Value args);
  void answer(bool approved);
  void choose(std::size_t which);
  void turn_list(int by);
  void parse(corbits::json::Value node, int depth);

  bool touch_;
  Actions actions_;
  clippy::Panel panel_{};
  std::uint32_t now_ = 0, next_frame_ = 0, next_level_ = 0;

  // Pip's look, and the line in its bubble a page at a time.
  std::string look_;
  // When a moment's look gives way to the resting one, counted from when
  // its line was said.
  std::optional<std::uint32_t> rest_due_;
  std::string line_;
  std::vector<std::string> pages_;
  std::size_t page_ = 0;
  std::uint32_t page_ms_ = 0, page_due_ = 0;
  bool speaking_ = false;
  bool was_active_ = false;
  int portrait_ = -1;

  std::optional<Screen> screen_;
  std::optional<Gate> gate_;
  // What the content area holds and how it was laid out, so a new page of
  // a line leaves the widgets drawn as they are.
  std::string composed_;
  std::uint32_t serial_ = 0;
  mutable std::optional<clippy::Layout> laid_;
  Fit fitted_{};
  std::vector<std::string> widgets_;
  lv_obj_t* list_ = nullptr;
  int list_page_ = 0;
  std::string paged_for_;

  std::array<Role, 3> roles_{};
  std::array<std::string, 3> labels_{};
  std::string reported_;
};

}  // namespace pip
