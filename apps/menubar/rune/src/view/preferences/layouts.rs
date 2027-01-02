//! The window's layouts as small pictures of the window.
use super::*;

const W: f32 = 124.;
const H: f32 = 78.;

fn bar(x: f32, y: f32, w: f32, h: f32, c: u32) -> El {
    el().absolute(x, y).size(w, h).radius(h / 2.).fill(ink(c))
}
fn page(out: El, x: f32, y: f32, w: f32, h: f32) -> El {
    let mut out = out.child(
        el().absolute(x, y)
            .size(w, h)
            .radius(5.)
            .fill(ink(0x3b3b3d)),
    );
    for (i, part) in [0.34, 0.62, 0.5].into_iter().enumerate() {
        out = out.child(bar(x + 7., y + 8. + i as f32 * 7., w * part, 3., 0x8b8b91))
    }
    out.child(bar(x + 6., y + h - 12., w - 12., 7., 0x59595c))
}
fn picture(l: Layout) -> El {
    let mut out = el().size(W, H).radius(9.).fill(ink(0x202021));
    for x in [6.4, 11.4, 16.4] {
        out = out.child(bar(x, 5.4, 3.2, 3.2, 0x77777d))
    }
    let side = |mut out: El, x: f32| {
        for (i, (w, c)) in [
            (18., 0xe8975a),
            (22., 0xa9baff),
            (15., 0x8fd6a5),
            (20., 0xc08be8),
            (12., 0xe8975a),
        ]
        .into_iter()
        .enumerate()
        {
            let y = 16. + i as f32 * 7.;
            out = out.child(bar(x, y, 3., 3., c)).child(bar(
                x + 6.,
                y,
                w,
                3.,
                if i == 1 { ACCENT } else { 0x66666c },
            ))
        }
        out
    };
    let tabs = |mut out: El, y: f32| {
        for i in 0..3 {
            out = out.child(bar(
                28. + i as f32 * 24.,
                y,
                21.,
                6.,
                if i == 0 { ACCENT } else { 0x4c4c4f },
            ))
        }
        out
    };
    match l {
        Layout::Left => page(side(out, 6.), 38., 5., 81., 68.),
        Layout::Right => page(side(out, 90.), 5., 13., 79., 60.),
        Layout::Above => page(tabs(out, 4.), 5., 14., 114., 59.),
        Layout::Below => page(tabs(out, 68.), 5., 13., 114., 51.),
    }
}
pub(super) fn tiles(s: &State, accent: Color) -> El {
    row()
        .w_full()
        .padding(14.)
        .justify_between()
        .children(LAYOUTS.iter().map(|&(id, name, l)| {
            let on = s.prefs.layout == l;
            let frame = el().padding(4.).radius(13.).child(picture(l));
            button(
                col()
                    .items_center()
                    .gap(7.)
                    .child(if on {
                        frame.border(2., accent)
                    } else {
                        frame.border(2., ink(0).alpha(0.))
                    })
                    .child(label(name, 12.5, 430., if on { WHITE } else { MUTED })),
                id,
                name,
                false,
            )
            .role("radio")
            .checked(on)
            .on_press(move |s: &mut State| s.set_layout(l))
        }))
}
