#include "Clippy.h"
#include <initializer_list>

LV_FONT_DECLARE(clippy_bold);
LV_FONT_DECLARE(clippy_digits);

namespace clippy {
namespace win95 {
namespace {
#include "icons.inc"

lv_img_dsc_t image(const uint8_t *data) {
    lv_img_dsc_t src{};
    src.header.cf = LV_IMG_CF_INDEXED_4BIT;
    src.header.w = src.header.h = 24;
    src.data_size = sizeof(clockPixels);
    src.data = data;
    return src;
}

// Coordinates below are relative to the widget. LVGL clips each primitive
// to the current strip, including when the display buffer is only a few lines.
struct Canvas {
    lv_draw_ctx_t *ctx;
    lv_obj_t *obj;
    lv_area_t bounds;
    int w, h;

    explicit Canvas(lv_event_t *e) : ctx(lv_event_get_draw_ctx(e)), obj(lv_event_get_target(e)) {
        lv_obj_get_coords(obj, &bounds);
        w = lv_area_get_width(&bounds);
        h = lv_area_get_height(&bounds);
    }

    void fill(int x, int y, int width, int height, uint32_t color) const {
        if (width <= 0 || height <= 0) return;
        lv_area_t area;
        x += bounds.x1;
        y += bounds.y1;
        lv_area_set(&area, x, y, x+width-1, y+height-1);
        lv_draw_rect_dsc_t style;
        lv_draw_rect_dsc_init(&style);
        style.bg_color = lv_color_hex(color);
        lv_draw_rect(ctx, &style, &area);
    }

    void bevel(int x, int y, int width, int height, bool down, uint32_t color) const {
        fill(x+2,y+2,width-4,height-4,color);
        for (int i=0; i<2; ++i) {
            const auto light = i ? 0xdfdfdfu : white;
            const auto dark = i ? shadow : ink;
            fill(x,y,width-1,1,down ? dark : light);
            fill(x,y,1,height-1,down ? dark : light);
            fill(x+width-1,y,1,height,down ? light : dark);
            fill(x,y+height-1,width,1,down ? light : dark);
            ++x; ++y; width-=2; height-=2;
        }
    }
};

void buttonDraw(lv_event_t *e) {
    Canvas c(e);
    const bool down = lv_obj_has_state(c.obj, LV_STATE_PRESSED) ||
                      lv_obj_has_state(c.obj, LV_STATE_USER_2);
    c.bevel(0,0,c.w,c.h,down,face);
    if (!lv_obj_has_state(c.obj, LV_STATE_USER_1)) return;
    const auto color = lv_obj_has_state(c.obj, LV_STATE_DISABLED) ? shadow : ink;
    for (int x=4; x<c.w-4; x+=2) {
        c.fill(x,4,1,1,color);
        c.fill(x,c.h-5,1,1,color);
    }
    for (int y=5; y<c.h-5; y+=2) {
        c.fill(4,y,1,1,color);
        c.fill(c.w-5,y,1,1,color);
    }
}

void buttonStateChanged(lv_event_t *e) {
    lv_obj_invalidate(lv_event_get_target(e));
}

void drawRecess(lv_event_t *e) {
    Canvas c(e);
    c.bevel(0,0,c.w,c.h,true,lv_event_get_user_data(e) ? ink : white);
}

void drawFrame(lv_event_t *e) {
    Canvas c(e);
    c.bevel(0,0,c.w,c.h,false,face);
}

lv_obj_t *container(lv_obj_t *parent, int width, int height) {
    auto *obj = lv_obj_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_clear_flag(obj, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_size(obj,width,height);
    return obj;
}

lv_obj_t *caption(lv_obj_t *parent, const char *text, const lv_font_t *type,
                  int width, lv_text_align_t align = LV_TEXT_ALIGN_CENTER) {
    auto *label = lv_label_create(parent);
    lv_obj_remove_style_all(label);
    lv_label_set_long_mode(label, LV_LABEL_LONG_CLIP);
    lv_obj_set_size(label,width,type->line_height);
    lv_obj_set_style_text_font(label,type,0);
    lv_obj_set_style_text_align(label,align,0);
    lv_label_set_text(label,text ? text : "");
    return label;
}

void heading(lv_obj_t *obj, const char *title, const void *src, int top, bool bold) {
    const auto *type = bold ? boldFont() : font();
    if (src) {
        auto *img = lv_img_create(obj);
        lv_img_set_src(img,src);
        lv_obj_set_pos(img,9,top-12);
    }
    const int x = src ? 40 : 8;
    auto *text = caption(obj,title,type,layout::content.width-x-6,
                         src || !bold ? LV_TEXT_ALIGN_LEFT : LV_TEXT_ALIGN_CENTER);
    lv_obj_set_pos(text,x,top-type->line_height/2);
}

#if LV_USE_BAR
int scaleValue(lv_obj_t *obj, int span) {
    const int64_t low = lv_bar_get_min_value(obj);
    const int64_t range = lv_bar_get_max_value(obj)-low;
    if (range<=0) return 0;
    return int(((lv_bar_get_value(obj)-low)*span+range/2)/range);
}

void drawProgress(lv_event_t *e) {
    Canvas c(e);
    c.bevel(0,0,c.w,c.h,true,face);
    const int count = int(reinterpret_cast<uintptr_t>(lv_event_get_user_data(e)));
    const int filled = scaleValue(c.obj,count);
    for (int i=0; i<filled; ++i) {
        int x = i*(c.w-6)/count;
        int next = (i+1)*(c.w-6)/count;
        c.fill(4+x,4,next-x-2,c.h-8,navy);
    }
}
#endif

#if LV_USE_SLIDER
void drawSlider(lv_event_t *e) {
    Canvas c(e);
    const int intervals = int(reinterpret_cast<uintptr_t>(lv_event_get_user_data(e)));
    const int span = c.w-20;
    c.bevel(7,9,c.w-14,6,true,face);
    for (int i=0; i<=intervals; ++i)
        c.fill(10+(i*span+intervals/2)/intervals,20,1,i%5==0 || i==intervals ? 7 : 4,ink);
    c.bevel(5+scaleValue(c.obj,span),2,11,20,false,face);
}
#endif
}

const lv_font_t *boldFont() { return &clippy_bold; }

const lv_img_dsc_t *icon(Icon id) {
    static const lv_img_dsc_t icons[] = {
        image(clockPixels),image(chartPixels),image(questionPixels),
        image(informationPixels),image(warningPixels)
    };
    return unsigned(id)<sizeof(icons)/sizeof(*icons) ? &icons[unsigned(id)] : nullptr;
}

void styleButton(lv_obj_t *button) {
    lv_obj_remove_style_all(button);
    lv_obj_set_style_text_color(button,lv_color_black(),0);
    lv_obj_set_style_text_color(button,lv_color_hex(shadow),LV_STATE_DISABLED);
    lv_obj_add_event_cb(button,buttonDraw,LV_EVENT_DRAW_MAIN,nullptr);
    // The bevel is custom drawn; LVGL has no pressed style to invalidate.
    for (auto event : {LV_EVENT_PRESSED,LV_EVENT_RELEASED,LV_EVENT_PRESS_LOST})
        lv_obj_add_event_cb(button,buttonStateChanged,event,nullptr);
}

lv_obj_t *option(lv_obj_t *parent, const char *title, const void *src) {
    auto *btn = lv_btn_create(parent);
    styleButton(btn);
    lv_obj_set_size(btn,layout::content.width,42);
    heading(btn,title,src,21,true);
    return btn;
}

lv_obj_t *listRow(lv_obj_t *parent, const char *title, const void *src) {
    auto *row = lv_btn_create(parent);
    lv_obj_remove_style_all(row);
    lv_obj_set_size(row,layout::content.width,30);
    lv_obj_set_style_bg_opa(row,LV_OPA_COVER,0);
    lv_obj_set_style_bg_color(row,lv_color_white(),0);
    lv_obj_set_style_text_color(row,lv_color_black(),0);
    for (auto state : {LV_STATE_CHECKED,LV_STATE_PRESSED}) {
        lv_obj_set_style_bg_color(row,lv_color_hex(navy),state);
        lv_obj_set_style_text_color(row,lv_color_white(),state);
    }
    lv_obj_set_style_text_color(row,lv_color_hex(shadow),LV_STATE_DISABLED);
    heading(row,title,src,15,false);
    return row;
}

lv_obj_t *frame(lv_obj_t *parent, const char *title, const void *src) {
    auto *obj = container(parent,layout::content.width,layout::content.height);
    lv_obj_set_style_text_color(obj,lv_color_black(),0);
    lv_obj_add_event_cb(obj,drawFrame,LV_EVENT_DRAW_MAIN,nullptr);
    heading(obj,title,src,22,true);
    return obj;
}

lv_obj_t *card(lv_obj_t *parent, const char *title, const void *src,
               const char *details, const char *footer) {
    auto *obj = frame(parent,title,src);
    lv_obj_set_height(obj,150);
    auto *body = container(obj,144,footer ? 62 : 92);
    lv_obj_set_pos(body,10,47);
    lv_obj_add_event_cb(body,drawRecess,LV_EVENT_DRAW_MAIN,nullptr);
    auto *text = caption(body,details,font(),134);
    lv_label_set_long_mode(text,LV_LABEL_LONG_WRAP);
    lv_obj_set_height(text,LV_SIZE_CONTENT);
    lv_obj_set_style_max_height(text,footer ? 56 : 86,0);
    lv_obj_center(text);
    if (footer) lv_obj_align(caption(obj,footer,font(),148),LV_ALIGN_BOTTOM_MID,0,-11);
    return obj;
}

Lcd lcd(lv_obj_t *parent, const char *number, const char *unit) {
    Lcd display{};
    display.root = container(parent,148,64);
    lv_obj_add_event_cb(display.root,drawRecess,LV_EVENT_DRAW_MAIN,display.root);
    lv_obj_set_style_text_color(display.root,lv_color_hex(phosphor),0);
    const bool hasUnit = unit && *unit;
    display.value = caption(display.root,number,&clippy_digits,hasUnit ? 102 : 140);
    lv_obj_align(display.value,LV_ALIGN_CENTER,hasUnit ? -19 : 0,0);
    display.unit = caption(display.root,unit,boldFont(),38);
    lv_obj_align(display.unit,LV_ALIGN_RIGHT_MID,-4,7);
    return display;
}

void Lcd::setValue(const char *number) const {
    lv_label_set_text(value,number ? number : "");
}

#if LV_USE_BAR
lv_obj_t *progress(lv_obj_t *parent, int percent, unsigned segments) {
    auto *bar = lv_bar_create(parent);
    lv_obj_remove_style_all(bar);
    lv_obj_set_size(bar,150,20);
    lv_bar_set_range(bar,0,100);
    lv_bar_set_value(bar,percent,LV_ANIM_OFF);
    segments = LV_CLAMP(1u,segments,48u);
    lv_obj_add_event_cb(bar,drawProgress,LV_EVENT_DRAW_MAIN_END,reinterpret_cast<void *>(uintptr_t(segments)));
    return bar;
}
#endif

#if LV_USE_SLIDER
lv_obj_t *slider(lv_obj_t *parent, int minValue, int maxValue, int value,
                 unsigned intervals, const char *lowLabel, const char *highLabel) {
    auto *obj = lv_slider_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_set_size(obj,148,48);
    lv_obj_set_style_pad_hor(obj,10,0);
    lv_obj_set_style_text_color(obj,lv_color_black(),0);
    lv_slider_set_range(obj,minValue,maxValue);
    lv_slider_set_value(obj,value,LV_ANIM_OFF);
    intervals = LV_CLAMP(1u,intervals,64u);
    lv_obj_add_event_cb(obj,drawSlider,LV_EVENT_DRAW_MAIN_END,reinterpret_cast<void *>(uintptr_t(intervals)));
    lv_obj_align(caption(obj,lowLabel,font(),65,LV_TEXT_ALIGN_LEFT),LV_ALIGN_BOTTOM_LEFT,-5,0);
    lv_obj_align(caption(obj,highLabel,font(),65,LV_TEXT_ALIGN_RIGHT),LV_ALIGN_BOTTOM_RIGHT,5,0);
    return obj;
}
#endif
}
}
