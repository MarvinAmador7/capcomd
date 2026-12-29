//! Bundled artwork from capcomd's design. Claude and OpenAI are Simple Icons
//! (CC0), trademarks of their respective owners. fx is our own monogram.
use super::*;

glyph!(
    CPU,
    "M5 5H19V19H5ZM9 9H15V15H9ZM9 2V5M15 2V5M9 19V22M15 19V22M2 9H5M2 15H5M19 9H22M19 15H22"
);
macro_rules! mark {
    ($name:ident, $id:literal) => {
        static $name: Icon = Icon {
            name: $id,
            view: 24.,
            body: include_str!(concat!("marks/", $id, ".svg")),
        };
    };
}
mark!(CLAUDE, "claude");
mark!(OPENAI, "openai");
mark!(FX, "fx");

pub(super) fn provider(id: &str, size: f32) -> El {
    let glyph = match id {
        "claude" => &CLAUDE,
        "codex" | "openai" => &OPENAI,
        "fx" => &FX,
        _ => &CPU,
    };
    icon(glyph, size)
        .color(ink(if id == "claude" { 0xd97757 } else { 0xffffff }))
        .a11y_hidden()
}

static APPLE: Icon = Icon {
    name: "apple",
    view: 24.,
    body: r#"<path fill="currentColor" stroke="none" d="M12 6C12 3 14 1 17 0C17 3 15 6 12 6ZM12 7C15 6 18 4 21 8C17 11 18 16 22 17C21 20 19 23 17 23C15 23 14 22 12 22C10 22 9 23 7.5 23C5 23 2 17 2 12C2 8 5 5.5 8 6C9.5 6 11 7 12 7Z"/>"#,
};
mark!(DOCKER, "docker");
mark!(GITHUB, "github");
glyph!(
    LAPTOP,
    "M4 17V6Q4 4.5 5.5 4.5H18.5Q20 4.5 20 6V17M1 18H23L21 20H3Z"
);
glyph!(
    CLOUD,
    "M7 19H18A4.5 4.5 0 0 0 18 10A7 7 0 0 0 4.5 10A4.7 4.7 0 0 0 7 19Z"
);
glyph!(SHIELD, "M12 2L21 6V11Q21 18 12 22Q3 18 3 11V6Z");

pub(super) fn place(id: &str, size: f32) -> El {
    let glyph = match id {
        "apple" => &APPLE,
        "docker" => &DOCKER,
        "github" => &GITHUB,
        "boxd" => &CLOUD,
        "shield" => &SHIELD,
        _ => &LAPTOP,
    };
    icon(glyph, size).color(ink(WHITE)).a11y_hidden()
}

// The Home mark uses the same 14 x 12 head as onboarding, in greys with
// a one-point checker. Cache the pixels instead of laying out 6,048 cells.
pub(super) fn home_mark() -> El {
    static HEAD: std::sync::OnceLock<rune::Pixels> = std::sync::OnceLock::new();
    let head = HEAD.get_or_init(|| {
        let mut pixels = Vec::with_capacity(84 * 72 * 4);
        for y in 0..72 {
            for x in 0..84 {
                let c = BOT[y / 6].as_bytes()[1 + x / 6];
                let rgb: [u8; 3] = match c {
                    b'A' => [164, 164, 172],
                    b'b' => [94, 94, 102],
                    b'B' => [142, 142, 150],
                    b'H' => [184, 184, 192],
                    b'V' => [20, 20, 23],
                    b'E' | b'M' => [228, 228, 234],
                    b'K' => [122, 122, 130],
                    b'G' => [110, 110, 118],
                    _ => [0, 0, 0],
                };
                let alpha = if c == b'.' {
                    0
                } else if (x + y) % 2 == 1 {
                    107
                } else {
                    59
                };
                pixels.extend(rgb);
                pixels.push(alpha);
            }
        }
        let head = rune::Pixels::new();
        head.set(84, 72, pixels);
        head
    });
    el().size(126., 108.).pixels(head).a11y_hidden()
}
