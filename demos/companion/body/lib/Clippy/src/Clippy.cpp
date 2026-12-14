#include "Clippy.h"
#include <initializer_list>

LV_FONT_DECLARE(clippy_sans);

namespace clippy {
const char *const portraitNames[portraitCount] = {
    "Hello", "Curious", "Happy", "Asleep", "Thinking", "Alert", "Worried",
    "Focused", "Proud", "Tired", "Fall", "Measure", "Confused", "Surprised",
    "Listening", "Speaking"
};

const char *portraitName(Portrait portrait) {
    return unsigned(portrait) < portraitCount ? portraitNames[unsigned(portrait)] : nullptr;
}

const lv_font_t *font() { return &clippy_sans; }

namespace {
struct Clip {
    uint8_t length;
    const uint8_t *frames[8];
};
#include "panels.inc"
#include "wifi.inc"
static_assert(sizeof(clips)/sizeof(Clip) == portraitCount, "Missing portrait clip");

struct Player {
    Portrait portrait;
    uint8_t index;
    bool audioDriven;
    Layout mode;
};

void invalidatePose(lv_obj_t *root) {
    lv_area_t area;
    lv_obj_get_coords(root, &area);
    area.x2 = area.x1+147;
    area.y2 = area.y1+201;
    lv_obj_invalidate_area(root, &area);
}

void visible(lv_obj_t *obj, bool show) {
    if (show) lv_obj_clear_flag(obj, LV_OBJ_FLAG_HIDDEN);
    else lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
}

void paint(lv_event_t *event) {
    auto *player = static_cast<Player *>(lv_event_get_user_data(event));
    if (lv_event_get_code(event) == LV_EVENT_DELETE) {
        lv_mem_free(player);
        return;
    }
    if (lv_event_get_code(event) != LV_EVENT_DRAW_MAIN_END) return;
    auto *ctx = lv_event_get_draw_ctx(event);
    lv_area_t bounds;
    lv_obj_get_coords(lv_event_get_target(event), &bounds);
    const int x0 = bounds.x1+4, y0 = bounds.y1+2;
    lv_draw_rect_dsc_t style;
    lv_draw_rect_dsc_init(&style);
    auto rect = [&](int x, int y, int w, int h, uint32_t color) {
        lv_area_t area;
        lv_area_set(&area, x0+x, y0+y, x0+x+w-1, y0+y+h-1);
        style.bg_color = lv_color_hex(color);
        lv_draw_rect(ctx, &style, &area);
    };
    rect(-4,200,320,38,0xc0c0c0);
    rect(-4,201,320,1,0xffffff);
    if (ctx->clip_area->x1 >= x0+144 || ctx->clip_area->y1 >= y0+200) return;
    if (player->portrait != Portrait::Listening) {
        rect(42,183,59,7,0x004040);
        rect(36,185,71,3,0x004040);
    }
    const auto *src = clips[unsigned(player->portrait)].frames[player->index];
    // The listening close-up runs to the edge of the button strip.
    const int offset = player->portrait == Portrait::Listening ? 8 : 0;
    for (int y=offset; y<192+offset && y0+y<=ctx->clip_area->y2; y+=2) {
        for (int x=0; x<144;) {
            const uint8_t run = *src++;
            const int w = 2*((run>>3)+1);
            if ((run&7)!=7 && y0+y+1>=ctx->clip_area->y1)
                rect(x,y,w,2,palette[run&7]);
            x += w;
        }
    }
    switch (player->portrait) {
    case Portrait::Speaking:
        for (int i=0; i<player->index/2; ++i) {
            const int h = 8 + 8*i;
            rect(112+i*7,78-h/2,4,h,0xffff00);
        }
        break;
    case Portrait::Thinking:
        for (int i=0; i<3; ++i)
            rect(10+i*10, 20-(player->index==i ? 6 : 0), 6,6,0xffffff);
        break;
    case Portrait::Happy:
    case Portrait::Proud:
        for (int x : {16,122}) {
            int y = x==16 ? 36 : 20;
            rect(x-6,y-1,14,3,0xffff00);
            rect(x,y-7,3,15,0xffff00);
        }
        break;
    case Portrait::Alert:
        rect(126,16,7,21,0xffff00);
        rect(126,42,7,7,0xffff00);
        break;
    case Portrait::Tired:
        rect(6,22,28,16,0xffffff);
        rect(34,26,3,8,0xffffff);
        rect(8,24,24,12,0x004040);
        rect(10,26,4,8,0xffff00);
        break;
    case Portrait::Asleep:
        for (int i=0; i<2; ++i) {
            int x=116+16*i, y=40-18*i-player->index*2;
            rect(x,y,12,3,0xffffff);
            for (int j=1; j<5; ++j) rect(x+10-2*j,y+j*2,3,3,0xffffff);
            rect(x,y+10,12,3,0xffffff);
        }
        break;
    default: break;
    }
}

// Keep the pointer part of the bubble's drawing so hiding it clears the tail too.
void bubbleTail(lv_event_t *event) {
    if (lv_event_get_code(event) == LV_EVENT_REFR_EXT_DRAW_SIZE) {
        lv_event_set_ext_draw_size(event, 22);
        return;
    }
    if (lv_event_get_code(event) != LV_EVENT_DRAW_MAIN_END) return;
    auto *obj = lv_event_get_target(event);
    lv_area_t area;
    lv_obj_get_coords(obj, &area);
    const int x = area.x1, y = (area.y1+area.y2)/2+6;
    lv_draw_rect_dsc_t style;
    lv_draw_rect_dsc_init(&style);
    style.bg_opa = lv_obj_get_style_bg_opa(obj, 0);
    auto triangle = [&](int inset, lv_color_t color) {
        lv_point_t points[3];
        points[0].x = points[2].x = x+2;
        points[0].y = y+inset;
        points[1].x = x-21+inset*2;
        points[1].y = y+17-inset;
        points[2].y = y+14-inset;
        style.bg_color = color;
        lv_draw_triangle(lv_event_get_draw_ctx(event), &style, points);
    };
    if (lv_obj_get_style_border_width(obj,0))
        triangle(0, lv_obj_get_style_border_color(obj,0));
    triangle(2, lv_obj_get_style_bg_color(obj,0));
}

template<size_t N>
lv_img_dsc_t descriptor(const uint8_t (&data)[N], unsigned width, unsigned height) {
    lv_img_dsc_t image{};
    image.header.cf = LV_IMG_CF_INDEXED_4BIT;
    image.header.w = width;
    image.header.h = height;
    image.data_size = N;
    image.data = data;
    return image;
}

void keyFlash(void *target, int32_t remaining) {
    auto *button = static_cast<lv_obj_t *>(target);
    if (lv_obj_has_state(button, LV_STATE_USER_2) == (remaining != 0)) return;
    if (remaining) lv_obj_add_state(button, LV_STATE_USER_2);
    else lv_obj_clear_state(button, LV_STATE_USER_2);
    lv_obj_invalidate(button);
}

void place(lv_obj_t *obj, layout::Rect area) {
    lv_obj_set_pos(obj,area.x,area.y);
    lv_obj_set_size(obj,area.width,area.height);
}

lv_obj_t *label(lv_obj_t *parent, int width, int height) {
    auto *obj = lv_label_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_set_size(obj, width, height);
    lv_obj_set_style_text_font(obj, &clippy_sans, 0);
    lv_obj_set_style_text_align(obj, LV_TEXT_ALIGN_CENTER, 0);
    return obj;
}

lv_obj_t *box(lv_obj_t *parent, int x, int y, int width, int height) {
    auto *obj = lv_obj_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_clear_flag(obj, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_pos(obj, x, y);
    lv_obj_set_size(obj, width, height);
    return obj;
}
}

Panel create(lv_obj_t *parent, const char *a, const char *b, const char *c) {
    Panel p{};
    p.root = box(parent, 0, 0, 320, 240);
    lv_obj_set_style_bg_color(p.root, lv_color_hex(0x008080), 0);
    lv_obj_set_style_bg_opa(p.root, LV_OPA_COVER, 0);
    auto *player = static_cast<Player *>(lv_mem_alloc(sizeof(Player)));
    LV_ASSERT_MALLOC(player);
    lv_obj_add_event_cb(p.root, paint, LV_EVENT_ALL, player);
    *player = {Portrait::Hello, 0, false, Layout::Exclusive};
    p.bubble = box(p.root, layout::bubble.x, layout::bubble.y, layout::bubble.width, layout::bubble.height);
    lv_obj_set_style_text_color(p.bubble,lv_color_black(),0);
    lv_obj_add_event_cb(p.bubble, bubbleTail, LV_EVENT_ALL, nullptr);
    lv_obj_set_style_bg_color(p.bubble, lv_color_hex(0xffffe1), 0);
    lv_obj_set_style_bg_opa(p.bubble, LV_OPA_COVER, 0);
    lv_obj_set_style_border_color(p.bubble, lv_color_black(), 0);
    lv_obj_set_style_border_width(p.bubble, 2, 0);
    lv_obj_set_style_radius(p.bubble, 9, 0);
    lv_obj_set_style_shadow_color(p.bubble, lv_color_hex(0x004040), 0);
    lv_obj_set_style_shadow_width(p.bubble, 1, 0);
    lv_obj_set_style_shadow_ofs_x(p.bubble, 4, 0);
    lv_obj_set_style_shadow_ofs_y(p.bubble, 4, 0);
    p.message = label(p.bubble, layout::textWidth, LV_SIZE_CONTENT);
    lv_obj_set_style_max_height(p.message, layout::textHeight, 0);
    lv_obj_center(p.message);
    const char *titles[] = {a,b,c};
    for (int i = 0; i < 3; ++i) {
        auto *btn = p.buttons[i] = lv_btn_create(p.root);
        win95::styleButton(btn);
        lv_obj_set_size(btn, 100, 28);
        lv_obj_set_pos(btn, 4 + 106*i, 208);
        auto *text = p.buttonLabels[i] = label(btn, 94, clippy_sans.line_height);
        // DOT rewrites the label's backing string when geometry isn't known yet.
        lv_label_set_long_mode(text, LV_LABEL_LONG_CLIP);
        p.setButtonLabel(static_cast<Key>(i), titles[i]);
        lv_obj_center(text);
    }
    p.wifi = lv_img_create(p.root);
    lv_obj_remove_style_all(p.wifi);
    lv_obj_set_size(p.wifi, 26, 14);
    lv_obj_set_pos(p.wifi, 288, 3);
    p.setWifiConnected(false);
    p.content = box(p.root,layout::content.x,layout::content.y,layout::content.width,layout::content.height);
    lv_obj_set_style_text_font(p.content, font(), 0);
    p.setMessage("Hello!");
    return p;
}

void Panel::setWifiConnected(bool connected) const {
    setWifiState(connected ? WifiState::Connected : WifiState::Disconnected);
}

void Panel::setWifiState(WifiState state) const {
    static const auto online = descriptor(connectedIcon,26,14);
    static const auto offline = descriptor(disconnectedIcon,26,14);
    static const auto searching = descriptor(searchingIcon,26,14);
    const auto *icon = state == WifiState::Connected ? &online :
                       state == WifiState::Searching ? &searching : &offline;
    if (lv_img_get_src(wifi) != icon) lv_img_set_src(wifi, icon);
}

void Panel::show(Portrait portrait, const char *text) const {
    setPortrait(portrait);
    setMessage(text);
}

void Panel::setPortrait(Portrait portrait) const {
    if (unsigned(portrait) >= portraitCount) return;
    auto *player = static_cast<Player *>(lv_obj_get_event_user_data(root, paint));
    *player = {portrait, 0, false, player->mode};
    invalidatePose(root);
}

void Panel::speak(float level) const {
    auto *player = static_cast<Player *>(lv_obj_get_event_user_data(root, paint));
    const unsigned band = level >= .70f ? 3 : level >= .35f ? 2 : level >= .05f ? 1 : 0;
    if (player->audioDriven && player->index/2 == band) return;
    *player = {Portrait::Speaking, static_cast<uint8_t>(band*2), true, player->mode};
    invalidatePose(root);
}

void Panel::setMessage(const char *text) const {
    lv_label_set_text(message, text ? text : "");
    setBubbleVisible(*lv_label_get_text(message) != '\0');
}

bool Panel::fits(const char *text) const {
    if (!text || !*text) return true;
    auto *player = static_cast<Player *>(lv_obj_get_event_user_data(root, paint));
    auto *type = lv_obj_get_style_text_font(message,0);
    lv_point_t size;
    lv_txt_get_size(&size, text, type,
                    lv_obj_get_style_text_letter_space(message,0),
                    lv_obj_get_style_text_line_space(message,0), layout::textWidth, LV_TEXT_FLAG_NONE);
    const int limit = player->mode == Layout::Compact ? type->line_height : layout::textHeight;
    return size.x <= layout::textWidth && size.y <= limit;
}

void Panel::setLayout(Layout mode) const {
    auto *player = static_cast<Player *>(lv_obj_get_event_user_data(root, paint));
    player->mode = mode;
    const bool compact = mode==Layout::Compact;
    place(bubble,compact ? layout::compactBubble : layout::bubble);
    place(content,compact ? layout::compactContent :
                  mode==Layout::Stacked ? layout::stackedContent : layout::content);
    lv_obj_set_style_max_height(message,compact ? lv_obj_get_style_text_font(message,0)->line_height :
                                layout::textHeight,0);
    const bool hasText = *lv_label_get_text(message);
    visible(bubble,hasText);
    visible(content,mode!=Layout::Exclusive || !hasText);
}

void Panel::setBubbleVisible(bool show) const {
    auto *player = static_cast<Player *>(lv_obj_get_event_user_data(root, paint));
    if (show && player->mode==Layout::Exclusive) visible(content, false);
    visible(bubble, show && *lv_label_get_text(message));
}

void Panel::setContentVisible(bool show) const {
    auto *player = static_cast<Player *>(lv_obj_get_event_user_data(root, paint));
    if (show && player->mode==Layout::Exclusive) visible(bubble, false);
    visible(content, show);
}

void Panel::advance() const {
    auto *player = static_cast<Player *>(lv_obj_get_event_user_data(root, paint));
    const Clip &clip = clips[unsigned(player->portrait)];
    const auto *previous = clip.frames[player->index];
    if (player->audioDriven) player->index ^= 1;
    else player->index = (player->index+1)%clip.length;
    if (previous == clip.frames[player->index]) return;
    invalidatePose(root);
}

void Panel::setButtonLabel(Key key, const char *text) const {
    lv_label_set_text(buttonLabels[unsigned(key)], text ? text : "");
}

const char *Panel::buttonLabel(Key key) const {
    return lv_label_get_text(buttonLabels[unsigned(key)]);
}

void Panel::setButtonEnabled(Key key, bool enabled) const {
    auto *btn = buttons[unsigned(key)];
    if (enabled) lv_obj_clear_state(btn, LV_STATE_DISABLED);
    else lv_obj_add_state(btn, LV_STATE_DISABLED);
}

void Panel::setButtonVisible(Key key, bool show) const {
    visible(buttons[unsigned(key)], show);
}

void Panel::clearDefaultButton() const {
    for (unsigned i=0; i<3; ++i) {
        lv_obj_clear_state(buttons[i],LV_STATE_USER_1);
        lv_obj_set_style_text_font(buttonLabels[i],font(),0);
        lv_obj_invalidate(buttons[i]);
    }
}

void Panel::setDefaultButton(Key key) const {
    clearDefaultButton();
    lv_obj_add_state(buttons[unsigned(key)],LV_STATE_USER_1);
    lv_obj_set_style_text_font(buttonLabels[unsigned(key)],win95::boldFont(),0);
}

void Panel::press(Key key) const {
    auto *btn = buttons[unsigned(key)];
    if (lv_obj_has_state(btn, LV_STATE_DISABLED)) return;
    for (auto *obj=btn; obj; obj=lv_obj_get_parent(obj))
        if (lv_obj_has_flag(obj, LV_OBJ_FLAG_HIDDEN)) return;
    // LVGL cancels animations bound to a deleted button, even when the click
    // handler tears down the screen. Don't touch the button after dispatch.
    lv_anim_t flash;
    lv_anim_init(&flash);
    lv_anim_set_var(&flash,btn);
    lv_anim_set_exec_cb(&flash,keyFlash);
    lv_anim_set_values(&flash,140,0);
    lv_anim_set_time(&flash,140);
    lv_anim_start(&flash);
    lv_event_send(btn, LV_EVENT_CLICKED, nullptr);
}
}
