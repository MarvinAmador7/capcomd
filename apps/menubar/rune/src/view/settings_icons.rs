//! The pixel masks from the capcomd Settings design, in the order of `SECTIONS`.
//! Each layer contains the fourteen 14-bit rows, most significant pixel first.
use super::*;

struct Tile {
    top: u32,
    bottom: u32,
    layers: &'static [(u32, [u16; 14])],
}
const TILES: [Tile; 12] = [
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
    // keys
    Tile {
        top: 0xffd257,
        bottom: 0xd8920a,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x0000, 0x0000, 0x0f00, 0x1980, 0x30fe, 0x30fe, 0x198a, 0x0f0a, 0x0000,
                0x0000, 0x0000, 0x0000, 0x0000,
            ],
        )],
    },
    // this mac
    Tile {
        top: 0x9aa7ff,
        bottom: 0x4a50c8,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x0000, 0x1ffe, 0x1002, 0x1212, 0x1002, 0x1212, 0x11e2, 0x1002, 0x1ffe,
                0x00c0, 0x03f0, 0x0000, 0x0000,
            ],
        )],
    },
    // docker
    Tile {
        top: 0x5cc8ff,
        bottom: 0x0b78c9,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x0000, 0x0060, 0x0060, 0x06d8, 0x06d8, 0x0000, 0x1ffe, 0x1ffe, 0x1ffc,
                0x0ff8, 0x07e0, 0x0000, 0x0000,
            ],
        )],
    },
    // cloud
    Tile {
        top: 0x7fe0c8,
        bottom: 0x17907f,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x0000, 0x00e0, 0x03f0, 0x07f8, 0x0ffc, 0x1ffe, 0x1ffe, 0x1ffe, 0x0ffc,
                0x0000, 0x0248, 0x0000, 0x0000,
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
    // capcomd
    Tile {
        top: 0xff9a3d,
        bottom: 0xf4600c,
        layers: &[(
            0xffffff,
            [
                0x0000, 0x00c0, 0x00c0, 0x0ffc, 0x1ffe, 0x1806, 0x1b36, 0x1b36, 0x1806, 0x19e6,
                0x1ffe, 0x0ffc, 0x0000, 0x0000,
            ],
        )],
    },
];

/// Every point of the mask is this many pixels, so a large tile is as crisp as a small one.
const K: usize = 6;
fn paint(tile: &Tile) -> rune::Pixels {
    let side = 22 * K;
    let mut data = Vec::with_capacity(side * side * 4);
    for v in 0..side {
        for h in 0..side {
            let (x, y) = (h / K, v / K);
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
                let tint =
                    (channel(tile.top) * (side - 1 - v) + channel(tile.bottom) * v) / (side - 1);
                data.push(glyph.map_or(tint, channel) as u8);
            }
            data.push(255);
        }
    }
    let icon = rune::Pixels::new();
    icon.set(side as u32, side as u32, data);
    icon
}

pub(super) fn tile(index: usize, size: f32) -> El {
    static ICONS: std::sync::OnceLock<[rune::Pixels; 12]> = std::sync::OnceLock::new();
    let icons = ICONS.get_or_init(|| TILES.each_ref().map(paint));
    el().size(size, size)
        .shrink_by(0.)
        .pixels(&icons[index])
        .radius(size * 0.27)
        .border(0.5, ink(WHITE).alpha(0.2))
        .a11y_hidden()
}
