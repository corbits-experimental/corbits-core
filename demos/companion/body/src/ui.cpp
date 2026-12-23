#include "ui.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace pip {
namespace {

using clippy::Key;
using clippy::Layout;
using clippy::Portrait;
using corbits::json::Value;
namespace win95 = clippy::win95;

// How Pip looks: each of the mind's expressions, and the looks the body
// takes of itself, as a portrait of the panel. A look the body takes with
// no line of the mind's to show says `bubble`; one with none keeps the
// line it has. While a line's sound plays Pip is Speaking whatever its
// look, moving with the sound; the look's portrait is where it lands.
//
// A look that marks a moment `lasts` that long once its line is said, and
// then Pip rests (Ui::resting): nothing else may come to replace it, as
// when the mind does not answer a wake. A look that lasts 0 is a state,
// kept until something changes it.
struct Look {
  std::string_view name;
  Portrait portrait;
  std::string_view bubble;
  std::uint32_t lasts;
};

constexpr std::array<Look, 14> kLooks = {{
    {"asleep", Portrait::Asleep, "Zzz...", 0},
    // Picked up.
    {"waking", Portrait::Surprised, "Oh! I'm up.", 3000},
    {"idle", Portrait::Hello, "Hello!", 0},
    // A turn of the mind's in flight.
    {"thinking", Portrait::Thinking, "Hmm...", 0},
    {"speaking", Portrait::Hello, "", 0},
    {"happy", Portrait::Happy, "", 3000},
    // A task of the mind's finished.
    {"proud", Portrait::Proud, "", 4000},
    {"puzzled", Portrait::Confused, "", 3000},
    // The hub out of reach, or a line that could not be played.
    {"worried", Portrait::Worried, "", 4000},
    // Shaken.
    {"alarmed", Portrait::Alert, "Whoa!", 3000},
    // The talk key held: Pip leans in to the person.
    {"listening", Portrait::Listening, "Listening...", 0},
    // A gate's question, or a screen's choice, waits on the person.
    {"asking", Portrait::Curious, "", 0},
    // A screen shows a reading.
    {"measuring", Portrait::Measure, "", 0},
    // A device with no mind to think with: no Wi-Fi, or no hub.
    {"alone", Portrait::Tired, "", 0},
}};

const Look& look_of(std::string_view name) {
  for (const auto& l : kLooks) {
    if (l.name == name) return l;
  }
  return kLooks[4];
}

// The panel ticks at 2 frames a second, as its art is drawn; a line's
// loudness moves Pip ten times a second.
constexpr std::uint32_t kFrameMs = 500, kLevelMs = 100;
// A page of a line stays up as long as it takes to say: about 15
// characters a second.
constexpr std::uint32_t kPageMsPerChar = 65, kLeastPageMs = 1200;

// The content area's heights in each layout (clippy::layout), and what a
// frame leaves below its title.
constexpr int kStacked = clippy::layout::stackedContent.height;
constexpr int kCompact = clippy::layout::compactContent.height;
constexpr int kExclusive = clippy::layout::content.height;
constexpr int kWidth = clippy::layout::content.width;
constexpr int kFrameTop = 40, kFrameInner = 132;
// The widgets' own sizes (Win95.h).
constexpr int kRow = 30, kOption = 42, kOptionGap = 7, kLcd = 64, kLcdWidth = 148, kBar = 20, kBarWidth = 150,
              kCard = 150, kIcon = 24, kLcdDigits = 140, kLcdDigitsWithUnit = 102, kGap = 6, kButtonText = 94, kCardTitle = kWidth - 46;

int line_height() { return clippy::font()->line_height; }

int text_height(const std::string& text, const lv_font_t* font, int width) {
  lv_point_t size;
  lv_txt_get_size(&size, text.c_str(), font, 0, 0, width, LV_TEXT_FLAG_NONE);
  return size.y;
}

int text_width(const std::string& text, const lv_font_t* font) {
  return lv_txt_get_width(text.c_str(), static_cast<std::uint32_t>(text.size()), font, 0, LV_TEXT_FLAG_NONE);
}

// `text` cut at a word, or a character, to fit `width` with an ellipsis.
std::string trimmed(std::string text, const lv_font_t* font, int width) {
  if (text_width(text, font) <= width) return text;
  while (!text.empty() && text_width(text + "\xE2\x80\xA6", font) > width) {
    text.pop_back();
    // Never half a UTF-8 character.
    while (!text.empty() && (static_cast<unsigned char>(text.back()) & 0xC0) == 0x80) text.pop_back();
    if (!text.empty() && (static_cast<unsigned char>(text.back()) & 0xC0) == 0xC0) text.pop_back();
  }
  while (!text.empty() && text.back() == ' ') text.pop_back();
  return text + "\xE2\x80\xA6";
}

std::string text_of(Value node, std::string_view key) {
  auto found = node.find_string(key);
  return found ? std::string(*found) : std::string();
}

double number_of(Value node, std::string_view key, double otherwise = 0) {
  auto found = node.find(key);
  return found && found->is_number() ? found->number() : otherwise;
}

std::string number(double v, int digits = 6) {
  char out[32];
  std::snprintf(out, sizeof out, "%.*g", digits, v);
  return out;
}

const lv_img_dsc_t* icon_of(std::string_view name) {
  if (name == "clock") return win95::icon(win95::Icon::Clock);
  if (name == "chart") return win95::icon(win95::Icon::Chart);
  if (name == "question") return win95::icon(win95::Icon::Question);
  if (name == "information") return win95::icon(win95::Icon::Information);
  if (name == "warning") return win95::icon(win95::Icon::Warning);
  return nullptr;
}

const char* layout_name(Layout layout) {
  switch (layout) {
    case Layout::Stacked:
      return "stacked";
    case Layout::Compact:
      return "compact";
    case Layout::Exclusive:
      break;
  }
  return "exclusive";
}

// What the mind wrote, made safe for the one-line description the body
// prints: no braces or brackets of the description's own.
std::string quoted(std::string_view text) {
  std::string out = "\"";
  for (char c : text) {
    out += c == '{' || c == '[' ? '(' : c == '}' || c == ']' ? ')' : c == '\n' ? ' ' : c;
  }
  return out + "\"";
}

lv_obj_t* label(lv_obj_t* parent, const std::string& text, const lv_font_t* font, std::uint32_t colour, int y,
                int height) {
  lv_obj_t* l = lv_label_create(parent);
  lv_obj_remove_style_all(l);
  lv_label_set_long_mode(l, LV_LABEL_LONG_DOT);
  lv_obj_set_size(l, kWidth, height);
  lv_obj_set_style_text_font(l, font, 0);
  lv_obj_set_style_text_color(l, lv_color_hex(colour), 0);
  lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
  lv_label_set_text(l, text.c_str());
  lv_obj_set_pos(l, 0, y);
  return l;
}

const char* role_label(Ui::Role role) {
  switch (role) {
    case Ui::Role::talk:
      return "Talk";
    case Ui::Role::allow:
      return "Allow";
    case Ui::Role::deny:
      return "Deny";
    case Ui::Role::close:
      return "Close";
    case Ui::Role::more:
      return "More";
    case Ui::Role::back:
      return "Back";
    default:
      return "";
  }
}

std::size_t list_items(const Ui::Screen& s) {
  for (const auto& b : s.blocks) {
    if (b.kind == Ui::Block::Kind::list) return b.items.size();
  }
  return 0;
}

bool has_icons(const Ui::Screen& s) {
  return std::any_of(s.choices.begin(), s.choices.end(), [](const Ui::Choice& c) { return icon_of(c.icon); });
}

bool has_content(const Ui::Screen& s) { return !s.blocks.empty() || has_icons(s); }

}  // namespace

void Ui::build() {
  lv_obj_t* scr = lv_scr_act();
  lv_obj_clear_flag(scr, LV_OBJ_FLAG_SCROLLABLE);
  panel_ = clippy::create(scr, "", "", "");
  for (int i = 0; i < 3; ++i) {
    lv_obj_set_user_data(panel_.buttons[i], reinterpret_cast<void*>(static_cast<std::intptr_t>(i)));
    lv_obj_add_event_cb(
        panel_.buttons[i],
        [](lv_event_t* e) {
          auto which = static_cast<int>(reinterpret_cast<std::intptr_t>(lv_obj_get_user_data(lv_event_get_target(e))));
          static_cast<Ui*>(lv_event_get_user_data(e))->key(which);
        },
        LV_EVENT_CLICKED, this);
  }
  if (actions_.talk) {
    lv_obj_add_event_cb(
        panel_.buttons[1],
        [](lv_event_t* e) {
          auto code = lv_event_get_code(e);
          auto& self = *static_cast<Ui*>(lv_event_get_user_data(e));
          if (self.roles_[1] != Role::talk) return;
          if (code == LV_EVENT_PRESSED) self.actions_.talk(true);
          if (code == LV_EVENT_RELEASED || code == LV_EVENT_PRESS_LOST) self.actions_.talk(false);
        },
        LV_EVENT_ALL, this);
  }
  panel_.setWifiState(clippy::WifiState::Searching);
  local("asleep");
}

std::optional<std::uint32_t> Ui::act(std::string_view ref, Value args, std::uint32_t now) {
  now_ = now;
  if (ref == "face") {
    local(text_of(args, "expression"));
    return 0;
  }
  if (ref == "say") {
    auto text = text_of(args, "text");
    auto ms = static_cast<std::uint32_t>(std::clamp<std::size_t>(500 + 45 * text.size(), 1200, 4000));
    auto expression = text_of(args, "expression");
    start_line(expression.empty() ? "speaking" : expression, text, ms);
    return ms;
  }
  if (ref == "screen") {
    if (auto tree = args.find("tree")) {
      if (auto root = tree->find("root")) open_screen(*root);
    }
    return 0;
  }
  if (ref == "gate") {
    open_gate(args);
    return std::nullopt;
  }
  return 0;
}

void Ui::start_line(std::string_view look, std::string_view text, std::uint32_t dwell_ms) {
  set_look(look);
  line_ = text;
  page_ms_ = dwell_ms;
  // Until it is cut into pages for the layout it lands in, the line is one
  // page, up from now.
  pages_ = {line_};
  page_ = 0;
  page_due_ = now_ + 1;
  paged_for_.clear();
  refresh();
}

// The line cut between words into pages that each fit the bubble as the
// panel is laid out now.
void Ui::paginate() {
  pages_.clear();
  std::string page;
  std::size_t at = 0;
  while (at < line_.size()) {
    auto end = std::min(line_.find(' ', at), line_.size());
    std::string word = line_.substr(at, end - at);
    at = end + 1;
    if (word.empty()) continue;
    std::string longer = page.empty() ? word : page + " " + word;
    if (!page.empty() && !panel_.fits(longer.c_str())) {
      pages_.push_back(page);
      page = word;
    } else {
      page = longer;
    }
  }
  if (!page.empty() || pages_.empty()) pages_.push_back(page);
  page_ = 0;
  auto ms = page_ms_ != 0 ? page_ms_ / static_cast<std::uint32_t>(pages_.size())
                          : std::max(kLeastPageMs, kPageMsPerChar * static_cast<std::uint32_t>(pages_[0].size()));
  page_due_ = now_ + ms;
}

// A line is said while its pages turn, its last page is up for as long as
// it takes to read, or its sound plays.
bool Ui::line_active() const {
  return !line_.empty() && (page_ + 1 < pages_.size() || static_cast<std::int32_t>(now_ - page_due_) < 0 || speaking_);
}

// A line said stays in the bubble while nothing needs its place: a line of
// many pages leaves no half of itself beside a screen.
bool Ui::line_kept() const {
  if (line_.empty() || line_active()) return false;
  return pages_.size() <= 1 || !(gate_ || (screen_ && has_content(*screen_)));
}

// The heights of a screen's parts as `f` lays them out, with the gaps
// between them.
int Ui::height(const Fit& f) const {
  const auto& s = *screen_;
  const auto* font = clippy::font();
  std::vector<int> parts;
  if (f.title && !f.framed) parts.push_back(win95::boldFont()->line_height);
  for (const auto& b : s.blocks) {
    switch (b.kind) {
      case Block::Kind::text:
        parts.push_back(text_height(b.text, b.bold ? win95::boldFont() : font, kWidth));
        break;
      case Block::Kind::number:
        parts.push_back(kLcd + (b.caption.empty() ? 0 : 2 + line_height()));
        break;
      case Block::Kind::bar:
        parts.push_back(kBar + (b.caption.empty() ? 0 : 4 + line_height()));
        break;
      case Block::Kind::list:
        parts.push_back(f.rows * kRow);
        break;
      case Block::Kind::note:
        parts.push_back(std::max(kIcon, text_height(b.text, font, kWidth - 32)));
        break;
      case Block::Kind::icon:
        parts.push_back(kIcon);
        break;
    }
  }
  if (f.options) {
    auto n = static_cast<int>(s.choices.size());
    parts.push_back(n * kOption + (n - 1) * kOptionGap);
  }
  int total = 0;
  for (int p : parts) total += p;
  total += kGap * std::max(0, static_cast<int>(parts.size()) - 1);
  return total;
}

// The layout for the screen open now, and what of it the layout holds:
// with Pip saying something beside it, the content goes under the bubble
// when it has room there (stacked under a whole bubble; compact under one
// line, when what Pip says fits one), and takes the whole area otherwise,
// the bubble showing over it while the line is said. A list shows the rows it has room for, at least
// two, the rest a scroll or a page away; a screen's title, then a choice's
// options, give way before the layout does.
Ui::Fit Ui::fit(bool bubble) const {
  const auto& s = *screen_;
  auto items = static_cast<int>(list_items(s));
  auto in = [&](Fit f, int area, int least) -> std::optional<Fit> {
    // A layout that would show nothing of the content is no fit for it.
    if (s.blocks.empty() && !f.options && !f.title) return std::nullopt;
    f.rows = items;
    int over = height(f) - area;
    if (over > 0 && items > 0) f.rows = std::max(0, items - (over + kRow - 1) / kRow);
    if (f.rows < std::min(items, least) || height(f) > area) return std::nullopt;
    return f;
  };
  std::vector<bool> titles = s.title.empty() ? std::vector<bool>{false} : std::vector<bool>{true, false};
  std::vector<bool> options = has_icons(s) ? std::vector<bool>{true, false} : std::vector<bool>{false};
  if (bubble) {
    // Over one line of the bubble when the line fits one; under a whole
    // bubble when it is longer.
    bool one_line = false;
    if (!line_.empty() || !s.prompt.empty()) {
      lay(Layout::Compact);
      one_line = panel_.fits((line_active() || s.prompt.empty() ? line_ : s.prompt).c_str());
    }
    std::vector<std::pair<Layout, bool>> tries{{Layout::Stacked, true}};
    if (one_line) {
      tries.insert(tries.end(), {{Layout::Compact, true}, {Layout::Stacked, false}, {Layout::Compact, false}});
    } else {
      tries.emplace_back(Layout::Stacked, false);
    }
    for (auto [layout, title] : tries) {
      if (title && s.title.empty()) continue;
      for (bool o : options) {
        bool stacked = layout == Layout::Stacked;
        if (auto f = in({layout, title, false, o}, stacked ? kStacked : kCompact, stacked ? items : 2)) return *f;
      }
    }
  }
  for (bool o : options) {
    if (!s.title.empty()) {
      if (auto f = in({Layout::Exclusive, true, true, o}, kFrameInner, 2)) return *f;
    }
    for (bool t : titles) {
      if (auto f = in({Layout::Exclusive, t, false, o}, kExclusive, 1)) return *f;
    }
  }
  return {Layout::Exclusive, false, false, false, std::min(items, kExclusive / kRow)};
}

void Ui::refresh() {
  bool screen = screen_ && has_content(*screen_);
  bool content = gate_.has_value() || screen;
  bool prompt = screen_ && !screen_->prompt.empty();
  Fit f{};
  if (screen && !gate_) f = fit(line_active() || prompt || line_kept());
  lay(f.layout);
  if (paged_for_ != line_ + "\n" + layout_name(f.layout)) {
    paged_for_ = line_ + "\n" + layout_name(f.layout);
    if (!line_.empty()) paginate();
  }
  bool active = line_active();
  std::string text;
  if (active) {
    text = pages_[page_];
  } else if (prompt) {
    text = screen_->prompt;
  } else if (line_kept()) {
    text = pages_[page_];
  }
  // The whole area is the content's once Pip has said its line.
  if (content && f.layout == Layout::Exclusive && !active) text.clear();

  std::string key;
  if (gate_) {
    key = "gate " + std::to_string(serial_);
  } else if (screen) {
    key = "screen " + std::to_string(serial_) + " " + layout_name(f.layout) + " " + std::to_string(f.title) +
          std::to_string(f.framed) + std::to_string(f.options) + " " + std::to_string(f.rows);
  }
  if (key != composed_) {
    lv_obj_clean(panel_.content);
    list_ = nullptr;
    widgets_.clear();
    fitted_ = f;
    if (gate_) {
      compose_gate();
    } else if (screen) {
      compose(f);
    }
    composed_ = key;
  }
  if (text != lv_label_get_text(panel_.message)) panel_.setMessage(text.c_str());
  bool shown = content && (f.layout != Layout::Exclusive || text.empty());
  if (shown == lv_obj_has_flag(panel_.content, LV_OBJ_FLAG_HIDDEN)) panel_.setContentVisible(shown);

  if (speaking_) {
    if (portrait_ != static_cast<int>(Portrait::Speaking)) {
      panel_.speak(actions_.loudness ? actions_.loudness() : 0);
      portrait_ = static_cast<int>(Portrait::Speaking);
      next_level_ = now_ + kLevelMs;
    }
  } else if (auto p = static_cast<int>(look_of(look_).portrait); p != portrait_) {
    panel_.setPortrait(look_of(look_).portrait);
    portrait_ = p;
  }
  was_active_ = line_active();
  set_buttons();
  report();
}

// The panel laid out as `layout`, unless it is already: laying it out
// again would redraw the bubble and the content for nothing.
void Ui::lay(Layout layout) const {
  if (laid_ == layout) return;
  laid_ = layout;
  panel_.setLayout(layout);
}

// The screen as `f` lays it out in the content area: one column, centred
// in the whole area and under the bubble's line, from the top under a
// whole bubble.
void Ui::compose(const Fit& f) {
  const auto& s = *screen_;
  lv_obj_t* parent = panel_.content;
  std::uint32_t ink = win95::white;
  int area = f.layout == Layout::Stacked ? kStacked : f.layout == Layout::Compact ? kCompact : kExclusive;
  int top = 0;
  if (f.framed) {
    parent = win95::frame(parent, s.title.c_str());
    widgets_.push_back("frame " + quoted(s.title));
    ink = win95::ink;
    area = kFrameInner;
    top = kFrameTop;
  }
  int total = height(f);
  int y = top + (f.layout == Layout::Stacked ? 0 : (area - total) / 2);
  const auto* font = clippy::font();
  const auto* bold = win95::boldFont();
  if (f.title && !f.framed) {
    label(parent, s.title, bold, ink, y, bold->line_height);
    widgets_.push_back("title " + quoted(s.title));
    y += bold->line_height + kGap;
  }
  for (const auto& b : s.blocks) {
    switch (b.kind) {
      case Block::Kind::text: {
        const auto* type = b.bold ? bold : font;
        int h = std::min(text_height(b.text, type, kWidth), area);
        label(parent, b.text, type, ink, y, h);
        widgets_.push_back("label " + quoted(b.text));
        y += h;
        break;
      }
      case Block::Kind::number: {
        // The digits as many as fit beside the unit; the unit goes under
        // them when even a number of two digits would not.
        auto lcd = win95::lcd(parent, b.text.c_str(), b.unit.empty() ? nullptr : b.unit.c_str());
        const auto* digits = lv_obj_get_style_text_font(lcd.value, 0);
        int room = b.unit.empty() ? kLcdDigits : kLcdDigitsWithUnit;
        std::string shown = b.text;
        for (int precision = 5; precision >= 1 && text_width(shown, digits) > room; --precision) {
          shown = number(std::strtod(b.text.c_str(), nullptr), precision);
        }
        lcd.setValue(shown.c_str());
        lv_obj_set_pos(lcd.root, (kWidth - kLcdWidth) / 2, y);
        widgets_.push_back("lcd " + shown + (b.unit.empty() ? "" : " " + b.unit));
        y += kLcd;
        if (!b.caption.empty()) {
          label(parent, b.caption, font, ink, y + 2, line_height());
          widgets_.push_back("label " + quoted(b.caption));
          y += 2 + line_height();
        }
        break;
      }
      case Block::Kind::bar: {
        if (!b.caption.empty()) {
          label(parent, b.caption, font, ink, y, line_height());
          widgets_.push_back("label " + quoted(b.caption));
          y += line_height() + 4;
        }
        lv_obj_set_pos(win95::progress(parent, b.percent), (kWidth - kBarWidth) / 2, y);
        widgets_.push_back("progress " + std::to_string(b.percent));
        y += kBar;
        break;
      }
      case Block::Kind::list: {
        // A list's rows in a viewport of the rows that fit, scrolled by
        // touch on a Core2 and a page at a time by the Basic's keys.
        list_ = lv_obj_create(parent);
        lv_obj_remove_style_all(list_);
        lv_obj_set_size(list_, kWidth, f.rows * kRow);
        lv_obj_set_pos(list_, 0, y);
        lv_obj_set_scroll_dir(list_, LV_DIR_VER);
        lv_obj_set_scroll_snap_y(list_, LV_SCROLL_SNAP_START);
        if (touch_) {
          // What a finger can scroll to, said by a bar down the rows' edge.
          lv_obj_set_scrollbar_mode(list_, LV_SCROLLBAR_MODE_AUTO);
          lv_obj_set_style_width(list_, 4, LV_PART_SCROLLBAR);
          lv_obj_set_style_bg_opa(list_, LV_OPA_COVER, LV_PART_SCROLLBAR);
          lv_obj_set_style_bg_color(list_, lv_color_hex(win95::shadow), LV_PART_SCROLLBAR);
        } else {
          lv_obj_set_scrollbar_mode(list_, LV_SCROLLBAR_MODE_OFF);
          lv_obj_clear_flag(list_, LV_OBJ_FLAG_SCROLLABLE);
        }
        for (std::size_t i = 0; i < b.items.size(); ++i) {
          auto* row = win95::listRow(list_, b.items[i].c_str());
          lv_obj_set_pos(row, 0, static_cast<lv_coord_t>(i) * kRow);
          lv_obj_add_flag(row, LV_OBJ_FLAG_SCROLL_ON_FOCUS);
        }
        widgets_.push_back("list");
        y += f.rows * kRow;
        break;
      }
      case Block::Kind::note: {
        auto* img = lv_img_create(parent);
        lv_img_set_src(img, icon_of(b.icon));
        int h = std::max(kIcon, text_height(b.text, font, kWidth - 32));
        lv_obj_set_pos(img, 0, y + (h - kIcon) / 2);
        auto* words = label(parent, b.text, font, ink, y, h);
        lv_obj_set_width(words, kWidth - 32);
        lv_obj_set_x(words, 32);
        lv_obj_set_style_text_align(words, LV_TEXT_ALIGN_LEFT, 0);
        lv_obj_set_style_pad_top(words, (h - text_height(b.text, font, kWidth - 32)) / 2, 0);
        widgets_.push_back("note " + b.icon + " " + quoted(b.text));
        y += h;
        break;
      }
      case Block::Kind::icon: {
        auto* img = lv_img_create(parent);
        lv_img_set_src(img, icon_of(b.icon));
        lv_obj_set_pos(img, (kWidth - kIcon) / 2, y);
        widgets_.push_back("icon " + b.icon);
        y += kIcon;
        break;
      }
    }
    y += kGap;
  }
  if (f.options) {
    for (std::size_t i = 0; i < s.choices.size(); ++i) {
      const auto& c = s.choices[i];
      auto* option = win95::option(parent, c.label.c_str(), icon_of(c.icon));
      lv_obj_set_pos(option, 0, y);
      lv_obj_set_user_data(option, reinterpret_cast<void*>(i));
      lv_obj_add_event_cb(
          option,
          [](lv_event_t* e) {
            auto which = reinterpret_cast<std::size_t>(lv_obj_get_user_data(lv_event_get_target(e)));
            static_cast<Ui*>(lv_event_get_user_data(e))->choose(which);
          },
          LV_EVENT_CLICKED, this);
      widgets_.push_back("option " + quoted(c.label) + (c.icon.empty() ? "" : " " + c.icon));
      y += kOption + kOptionGap;
    }
  }
  turn_list(0);
}

// A gate's question as a card: its title, and what allowing it does. A
// title too long for the card's heading is asked in the card's text.
void Ui::compose_gate() {
  std::string title = gate_->title, details = gate_->details;
  if (text_width(title, win95::boldFont()) > kCardTitle) {
    details = title + (details.empty() ? "" : "\n" + details);
    title = "Allow this?";
  }
  auto* card = win95::card(panel_.content, title.c_str(), win95::icon(win95::Icon::Question), details.c_str());
  lv_obj_set_pos(card, 0, (kExclusive - kCard) / 2);
  widgets_.push_back("card " + quoted(title) + " question");
}

// Each of the three buttons shows only while it does something: Talk on B
// where there is a microphone; a gate's Allow and Deny, the default bold;
// a screen's choices on A and C, and on a Basic, Close on B, or a list's
// pages turned by its keys.
void Ui::set_buttons() {
  std::array<Role, 3> roles{Role::none, actions_.talk ? Role::talk : Role::none, Role::none};
  std::array<std::string, 3> labels{};
  std::array<bool, 3> enabled{true, true, true};
  bool paged = false;
  int pages = 1;
  if (screen_ && list_ && fitted_.rows > 0) {
    auto items = static_cast<int>(list_items(*screen_));
    pages = (items + fitted_.rows - 1) / fitted_.rows;
    paged = !touch_ && pages > 1;
  }
  if (gate_) {
    roles[0] = Role::allow;
    roles[2] = Role::deny;
  } else if (screen_) {
    const auto& c = screen_->choices;
    if (!c.empty()) roles[0] = Role::left;
    if (c.size() > 1) roles[2] = Role::right;
    if (!actions_.talk) roles[1] = paged && !c.empty() ? Role::more : Role::close;
    if (paged && c.empty()) {
      roles[0] = Role::back;
      roles[2] = Role::more;
      enabled[0] = list_page_ > 0;
      enabled[2] = list_page_ + 1 < pages;
    }
  }
  int fallback = -1;
  for (int i = 0; i < 3; ++i) {
    if (roles[i] == Role::left || roles[i] == Role::right) {
      const auto& choice = screen_->choices[roles[i] == Role::left ? 0 : 1];
      labels[i] = trimmed(choice.label, clippy::font(), kButtonText);
    } else {
      labels[i] = role_label(roles[i]);
    }
    if (roles[i] == Role::allow) fallback = i;
  }
  for (int i = 0; i < 3; ++i) {
    auto k = static_cast<Key>(i);
    if (labels[i] != panel_.buttonLabel(k)) panel_.setButtonLabel(k, labels[i].c_str());
    bool visible = roles[i] != Role::none;
    if (visible == lv_obj_has_flag(panel_.buttons[i], LV_OBJ_FLAG_HIDDEN)) panel_.setButtonVisible(k, visible);
    panel_.setButtonEnabled(k, enabled[i]);
    labels_[i] = roles[i] == Role::none ? "" : enabled[i] ? labels[i] : "(" + labels[i] + ")";
  }
  if (fallback >= 0) {
    if (!lv_obj_has_state(panel_.buttons[fallback], LV_STATE_USER_1)) panel_.setDefaultButton(static_cast<Key>(fallback));
    labels_[fallback] += "*";
  } else if (std::any_of(panel_.buttons, panel_.buttons + 3, [](lv_obj_t* b) { return lv_obj_has_state(b, LV_STATE_USER_1); })) {
    panel_.clearDefaultButton();
  }
  roles_ = roles;
}

// What the body shows, on its standard output whenever it changes: Pip's
// look and the panel's portrait, the buttons' labels (a default one
// starred, a disabled one in parentheses), the content beside Pip as its
// layout and widgets while it shows, and the bubble's page.
void Ui::report() {
  auto portrait = speaking_ ? Portrait::Speaking : look_of(look_).portrait;
  std::string line = "look " + look_ + " " + clippy::portraitName(portrait) + " [";
  for (int i = 0; i < 3; ++i) {
    if (i > 0) line += "|";
    line += labels_[i];
  }
  line += "] ";
  if (!composed_.empty() && !lv_obj_has_flag(panel_.content, LV_OBJ_FLAG_HIDDEN)) {
    line += std::string(layout_name(fitted_.layout)) + "{";
    for (std::size_t i = 0; i < widgets_.size(); ++i) {
      if (i > 0) line += "; ";
      line += widgets_[i];
      if (widgets_[i] == "list" && screen_) {
        auto items = static_cast<int>(list_items(*screen_));
        int first = list_page_ * fitted_.rows;
        line += " " + std::to_string(first + 1) + "-" + std::to_string(std::min(items, first + fitted_.rows)) + "/" +
                std::to_string(items);
      }
    }
    line += "} ";
  }
  if (!lv_obj_has_flag(panel_.bubble, LV_OBJ_FLAG_HIDDEN)) line += lv_label_get_text(panel_.message);
  if (line == reported_) return;
  reported_ = line;
  std::printf("%s\n", line.c_str());
  std::fflush(stdout);
}

void Ui::online(Net net) {
  panel_.setWifiState(net == Net::connected   ? clippy::WifiState::Connected
                      : net == Net::searching ? clippy::WifiState::Searching
                                              : clippy::WifiState::Disconnected);
}

void Ui::parse(Value node, int depth) {
  auto& s = *screen_;
  auto t = text_of(node, "t");
  auto children = node.find("children");
  if (t == "stack" && children) {
    for (auto child : children->items()) parse(child, depth + 1);
  } else if (t == "row" && children) {
    // An icon before a text is a note; any other row stacks, as two of
    // most widgets do not fit the content's width side by side.
    std::vector<Value> parts(children->items().begin(), children->items().end());
    if (parts.size() == 2 && text_of(parts[0], "t") == "icon" && text_of(parts[1], "t") == "text" &&
        icon_of(text_of(parts[0], "name"))) {
      Block b{Block::Kind::note};
      b.icon = text_of(parts[0], "name");
      b.text = text_of(parts[1], "text");
      s.blocks.push_back(std::move(b));
    } else {
      for (auto child : parts) parse(child, depth + 1);
    }
  } else if (t == "text") {
    Block b{Block::Kind::text};
    b.text = text_of(node, "text");
    b.bold = text_of(node, "size") == "large";
    s.blocks.push_back(std::move(b));
  } else if (t == "num" || t == "gauge") {
    Block b{Block::Kind::number};
    b.text = number(number_of(node, "value"));
    b.unit = text_of(node, "unit");
    b.caption = text_of(node, "label");
    if (t == "gauge") {
      auto range = number(number_of(node, "min")) + " to " + number(number_of(node, "max", 100));
      b.caption = b.caption.empty() ? range : b.caption + ", " + range;
    }
    s.blocks.push_back(std::move(b));
  } else if (t == "bar") {
    Block b{Block::Kind::bar};
    double value = number_of(node, "value"), max = number_of(node, "max", 100);
    b.percent = max > 0 ? static_cast<int>(std::lround(std::clamp(value / max, 0.0, 1.0) * 100)) : 0;
    b.caption = text_of(node, "label");
    if (b.caption.empty()) b.caption = number(value) + " of " + number(max);
    s.blocks.push_back(std::move(b));
  } else if (t == "list") {
    Block b{Block::Kind::list};
    if (auto items = node.find("items")) {
      for (auto item : items->items()) b.items.emplace_back(item.string());
    }
    if (!b.items.empty()) s.blocks.push_back(std::move(b));
  } else if (t == "icon") {
    Block b{Block::Kind::icon};
    b.icon = text_of(node, "name");
    if (icon_of(b.icon)) s.blocks.push_back(std::move(b));
  } else if (t == "buttons") {
    for (const char* side : {"left", "right"}) {
      if (auto c = node.find(side)) s.choices.push_back({text_of(*c, "label"), text_of(*c, "say"), text_of(*c, "icon")});
    }
  }
}

void Ui::open_screen(Value root) {
  screen_.emplace();
  parse(root, 0);
  auto& s = *screen_;
  if (!s.blocks.empty() && s.blocks[0].kind == Block::Kind::text && !s.blocks[0].bold) {
    if (s.blocks.size() == 1 && !s.choices.empty()) {
      s.prompt = s.blocks[0].text;
      s.blocks.erase(s.blocks.begin());
    } else if (s.blocks.size() > 1) {
      s.title = s.blocks[0].text;
      s.blocks.erase(s.blocks.begin());
    }
  }
  // A question goes in the bubble when it fits there beside what it asks
  // about; otherwise it is the content's first line.
  if (!s.prompt.empty()) {
    auto f = has_content(s) ? fit(true) : Fit{};
    lay(f.layout);
    if ((has_content(s) && f.layout == Layout::Exclusive) || !panel_.fits(s.prompt.c_str())) {
      s.blocks.insert(s.blocks.begin(), Block{Block::Kind::text, s.prompt});
      s.prompt.clear();
    }
  }
  set_look(resting());
  // Whatever Pip said before the screen came has been said.
  if (!line_active()) line_.clear();
  list_page_ = 0;
  ++serial_;
  refresh();
}

void Ui::close_screen() {
  if (!screen_) return;
  // The screen's own look goes with it; a moment's look runs its course.
  if (look_ == resting()) look_ = "idle";
  screen_.reset();
  list_page_ = 0;
}

void Ui::open_gate(Value args) {
  close_screen();
  gate_ = Gate{text_of(args, "runId"), text_of(args, "gateId"), text_of(args, "prompt"), text_of(args, "details")};
  ++serial_;
  set_look(resting());
  line_.clear();
  refresh();
  if (actions_.alert) actions_.alert();
}

void Ui::withdraw_gate() {
  if (!gate_) return;
  gate_.reset();
  set_look(resting());
  line_.clear();
  refresh();
}

void Ui::answer(bool approved) {
  if (!gate_) return;
  actions_.answer(gate_->run, gate_->id, approved);
  gate_.reset();
  start_line(approved ? "happy" : "idle", approved ? "Allowed." : "Denied.", 0);
}

void Ui::key(int which) {
  switch (roles_[static_cast<std::size_t>(which)]) {
    case Role::allow:
      answer(true);
      break;
    case Role::deny:
      answer(false);
      break;
    case Role::left:
      choose(0);
      break;
    case Role::right:
      choose(1);
      break;
    case Role::close:
      close_screen();
      refresh();
      break;
    case Role::more:
      turn_list(1);
      break;
    case Role::back:
      turn_list(-1);
      break;
    case Role::talk:
    case Role::none:
      break;
  }
}

void Ui::choose(std::size_t which) {
  if (!screen_ || which >= screen_->choices.size()) return;
  auto say = screen_->choices[which].say;
  close_screen();
  actions_.tell(say);
  local("thinking");
}

// The list's page `by` pages on, round to the first after the last.
void Ui::turn_list(int by) {
  if (!list_ || !screen_ || fitted_.rows == 0) return;
  auto items = static_cast<int>(list_items(*screen_));
  int pages = (items + fitted_.rows - 1) / fitted_.rows;
  list_page_ = by == 0 ? 0 : (list_page_ + by + pages) % pages;
  lv_obj_scroll_to_y(list_, list_page_ * fitted_.rows * kRow, LV_ANIM_OFF);
  if (by != 0) refresh();
}

void Ui::press(char button) {
  if (button == 'a' || button == 'b' || button == 'c') panel_.press(static_cast<Key>(button - 'a'));
}

void Ui::local(std::string_view look) {
  close_screen();
  const auto& found = look_of(look);
  if (found.bubble.empty()) {
    set_look(found.name);
    refresh();
  } else {
    start_line(found.name, found.bubble, 0);
  }
}

void Ui::speak_line(std::string_view text, std::string_view look) {
  speaking_ = true;
  portrait_ = -1;
  start_line(look.empty() ? "speaking" : look, text, 0);
}

void Ui::spoken() {
  if (!speaking_) return;
  speaking_ = false;
  refresh();
}

void Ui::note(std::string_view text, std::string_view look) {
  close_screen();
  start_line(look, text, 0);
}

void Ui::set_look(std::string_view look) {
  look_ = look_of(look).name;
  rest_due_.reset();
}

// The look Pip keeps while nothing happens: asking while a gate or a
// screen's choice waits, measuring beside a reading, idle otherwise.
std::string_view Ui::resting() const {
  if (gate_) return "asking";
  if (!screen_) return "idle";
  const auto& s = *screen_;
  if (std::any_of(s.blocks.begin(), s.blocks.end(), [](const Block& b) { return b.kind == Block::Kind::number; })) {
    return "measuring";
  }
  return s.choices.empty() ? "idle" : "asking";
}

// A moment's look over, Pip rests. What was said goes with it, unless a
// screen is up, whose layout the line is part of.
void Ui::rest() {
  set_look(resting());
  if (!screen_ && !gate_) line_.clear();
  refresh();
}

void Ui::tick(std::uint32_t now) {
  now_ = now;
  if (look_of(look_).lasts == 0 || line_active()) {
    rest_due_.reset();
  } else if (!rest_due_) {
    rest_due_ = now + look_of(look_).lasts;
  } else if (static_cast<std::int32_t>(now - *rest_due_) >= 0) {
    rest();
  }
  if (page_ + 1 < pages_.size() && static_cast<std::int32_t>(now - page_due_) >= 0) {
    ++page_;
    page_due_ = now + (page_ms_ != 0 ? page_ms_ / static_cast<std::uint32_t>(pages_.size())
                                     : std::max(kLeastPageMs, kPageMsPerChar *
                                                                  static_cast<std::uint32_t>(pages_[page_].size())));
    refresh();
  } else if (line_active() != was_active_) {
    refresh();
  }
  if (speaking_ && actions_.loudness && static_cast<std::int32_t>(now - next_level_) >= 0) {
    next_level_ = now + kLevelMs;
    panel_.speak(actions_.loudness());
  }
  if (static_cast<std::int32_t>(now - next_frame_) >= 0) {
    next_frame_ = now + kFrameMs;
    panel_.advance();
  }
}

}  // namespace pip
