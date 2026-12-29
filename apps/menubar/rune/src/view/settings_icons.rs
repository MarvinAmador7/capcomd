//! The seven pixel masks from the capcomd Settings design, in sidebar order.
//! Each layer contains the fourteen 14-bit rows, most significant pixel first.
use super::*;

struct Tile {
    top: u32,
    bottom: u32,
    layers: &'static [(u32, [u16; 14])],
}
const TILES: [Tile; 7] = [
    // general
    Tile {
        top: 0xa7adb8,
        bottom: 0x4a4f59,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x00c0, 0x04c8, 0x0edc, 0x07f8, 0x0738, 0x1e1e, 0x1e1e, 0x0738, 0x07f8,
                0x0edc, 0x04c8, 0x00c0, 0x0000,
            ],
        )],
    },
    // notifications
    Tile {
        top: 0xff8a63,
        bottom: 0xdd3524,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x1002, 0x2409, 0x28c5, 0x29e5, 0x24c9, 0x10c2, 0x00c0, 0x01e0, 0x0120,
                0x0330, 0x0210, 0x0618, 0x0000,
            ],
        )],
    },
    // interface
    Tile {
        top: 0x56b0ff,
        bottom: 0x0f55d0,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x0000, 0x1ffe, 0x1ffe, 0x1a01, 0x1afd, 0x1a01, 0x1af1, 0x1a01, 0x1af9,
                0x1a01, 0x1ffe, 0x0000, 0x0000,
            ],
        )],
    },
    // shortcuts
    Tile {
        top: 0x8792a3,
        bottom: 0x363d49,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x0c0c, 0x1212, 0x1212, 0x0ffc, 0x0210, 0x0210, 0x0210, 0x0210, 0x0ffc,
                0x1212, 0x1212, 0x0c0c, 0x0000,
            ],
        )],
    },
    // runs
    Tile {
        top: 0x4b4fc4,
        bottom: 0x151646,
        layers: &[
            (
                0xffffff,
                [
                    0x00c0, 0x01e0, 0x0120, 0x0330, 0x03f0, 0x03f0, 0x03f0, 0x07f8, 0x0dec, 0x09e4,
                    0x0000, 0x0000, 0x0000, 0x0000,
                ],
            ),
            (
                0xffcf5a,
                [
                    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000,
                    0x00c0, 0x0120, 0x00c0, 0x0000,
                ],
            ),
        ],
    },
    // accounts
    Tile {
        top: 0xa684ff,
        bottom: 0x5530cf,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x00c0, 0x00c0, 0x07f8, 0x0ffc, 0x0804, 0x0b34, 0x0b34, 0x0804, 0x09e4,
                0x0ffc, 0x07f8, 0x0000, 0x0000,
            ],
        )],
    },
    // about
    Tile {
        top: 0xffa850,
        bottom: 0xe85a08,
        layers: &[
            (
                0xffffff,
                [
                    0x0000, 0x0000, 0x00c0, 0x0040, 0x01e0, 0x39e7, 0x29e5, 0x2ffd, 0x29e5, 0x39e7,
                    0x01e0, 0x0000, 0x0000, 0x0000,
                ],
            ),
            (
                0xffc58f,
                [
                    0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x0000, 0x1002, 0x1002, 0x1002, 0x0000,
                    0x0000, 0x0000, 0x0000, 0x0000,
                ],
            ),
        ],
    },
];

fn paint(tile: &Tile) -> rune::Pixels {
    let mut data = Vec::with_capacity(22 * 22 * 4);
    for y in 0..22usize {
        for x in 0..22usize {
            let glyph = if (4..18).contains(&x) && (4..18).contains(&y) {
                tile.layers
                    .iter()
                    .rev()
                    .find(|(_, rows)| rows[y - 4] & (1 << (17 - x)) != 0)
                    .map(|(rgb, _)| *rgb)
            } else {
                None
            };
            for shift in [16, 8, 0] {
                let channel = |rgb: u32| ((rgb >> shift) & 255u32) as usize;
                let v = (channel(tile.top) * (21 - y) + channel(tile.bottom) * y) / 21;
                let tint = if (x + y) % 2 == 1 {
                    v + (255 - v) * 7 / 100
                } else {
                    v
                };
                data.push(glyph.map_or(tint, channel) as u8);
            }
            data.push(255);
        }
    }
    let icon = rune::Pixels::new();
    icon.set(22, 22, data);
    icon
}

pub(super) fn tile(index: usize) -> El {
    static ICONS: std::sync::OnceLock<[rune::Pixels; 7]> = std::sync::OnceLock::new();
    let icons = ICONS.get_or_init(|| TILES.each_ref().map(paint));
    el().size(22., 22.)
        .pixels(&icons[index])
        .radius(6.)
        .border(0.5, ink(WHITE).alpha(0.2))
        .a11y_hidden()
}
