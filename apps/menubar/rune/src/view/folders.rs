//! A project is a folder: its name, and a mark of its own that stays the same everywhere it shows.
use super::*;

/// The folder's name, from a local path or a remote ("…/moonpool.git").
pub(crate) fn name(repo: &str) -> &str {
    let last = repo
        .trim_end_matches('/')
        .rsplit(['/', ':'])
        .next()
        .unwrap_or("");
    last.strip_suffix(".git").unwrap_or(last)
}
/// What groups a run with others of the same folder.
pub(crate) fn id(r: &Value) -> &str {
    let id = field(r, "projectId");
    if id.is_empty() { field(r, "repo") } else { id }
}
/// A run's folder on screen.
pub(crate) fn of(r: &Value) -> &str {
    let name = name(field(r, "repo"));
    if name.is_empty() { "No folder" } else { name }
}

macro_rules! shape {
    ($name:ident, $body:literal) => {
        static $name: Icon = Icon {
            name: stringify!($name),
            view: 24.,
            body: $body,
        };
    };
}
shape!(
    CUBE,
    r#"<path fill="currentColor" fill-rule="evenodd" d="M11 2.6a2 2 0 0 1 2 0l7 4a2 2 0 0 1 1 1.8v7.2a2 2 0 0 1-1 1.8l-7 4a2 2 0 0 1-2 0l-7-4a2 2 0 0 1-1-1.8V8.400a2 2 0 0 1 1-1.8ZM12 10.900L18 7.500 17.200 6.200 12 9.200 6.800 6.200 6 7.500Z"/>"#
);
shape!(
    SPARK,
    r#"<path fill="currentColor" d="M12 2C13 8.500 15.500 11 22 12 15.500 13 13 15.500 12 22 11 15.500 8.500 13 2 12 8.500 11 11 8.500 12 2Z"/>"#
);
shape!(
    LAYERS,
    r#"<path fill="currentColor" d="M12 3 22 8.500 12 14 2 8.500Z"/><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" d="M3 14.500 12 19.500 21 14.500"/>"#
);
shape!(
    DROP,
    r#"<path fill="currentColor" d="M12 2C15.500 6.500 19 10.500 19 14.800A7 7 0 0 1 5 14.800C5 10.500 8.500 6.500 12 2Z"/>"#
);
shape!(
    BOLT,
    r#"<path fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M13.500 3 5 13.500H11L10 21 19 10.500H13Z"/>"#
);
shape!(
    PETALS,
    r#"<path fill="currentColor" d="M11 11H7a4 4 0 1 1 4-4ZM13 11V7a4 4 0 1 1 4 4ZM11 13V17a4 4 0 1 1-4-4ZM13 13H17a4 4 0 1 1-4 4Z"/>"#
);
shape!(
    WAVES,
    r#"<path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M3 8Q7.500 4 12 8T21 8M3 16Q7.500 12 12 16T21 16"/>"#
);
shape!(
    ORBIT,
    r#"<circle fill="currentColor" cx="12" cy="12" r="4.500"/><circle fill="none" stroke="currentColor" stroke-width="2.4" cx="12" cy="12" r="9"/>"#
);
static SHAPES: [&Icon; 8] = [
    &CUBE, &SPARK, &LAYERS, &DROP, &BOLT, &PETALS, &WAVES, &ORBIT,
];
/// Top and bottom of each ground: deep enough that the white shape reads on all of them.
const GROUNDS: [(u32, u32); 10] = [
    (0x4d8f8c, 0x2b5f63), // teal
    (0x4c9cf5, 0x1f6fd6), // blue
    (0x7a78d6, 0x504ea6), // indigo
    (0xf08a45, 0xcf5f1c), // orange
    (0xb05f86, 0x7c3c5c), // plum
    (0x5aa06b, 0x357347), // green
    (0xa88452, 0x765a31), // sand
    (0xe0606a, 0xb23a46), // red
    (0x9a63d8, 0x6d3bab), // violet
    (0x6b86a8, 0x465f7e), // slate
];

/// Which ground and shape a folder has: from its name alone, so its local copy and its remote agree.
pub(crate) fn look(name: &str) -> (usize, usize) {
    let hash = name.to_lowercase().bytes().fold(0xcbf2_9ce4_u32, |h, b| {
        (h ^ u32::from(b)).wrapping_mul(0x0100_0193)
    });
    (
        (hash >> 8) as usize % GROUNDS.len(),
        (hash >> 20) as usize % SHAPES.len(),
    )
}

/// The folder's own icon on its colour.
pub(super) fn badge(name: &str, size: f32) -> El {
    let (ground, shape) = look(name);
    let (top, bottom) = GROUNDS[ground];
    row()
        .size(size, size)
        .center()
        .radius(size * 0.29)
        .continuous_corners()
        .gradient(ink(top), ink(bottom))
        .border(0.5, veil(0.24))
        .child(icon(SHAPES[shape], size * 0.58).color(ink(0xffffff)))
        .a11y_hidden()
}
