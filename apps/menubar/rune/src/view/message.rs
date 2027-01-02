use super::*;

/// Stops whoever this box writes to, and everyone who works for them.
fn stop(s: &State, id: &str) -> El {
    let waiting = s.stopping.as_deref() == Some(id);
    let face = row()
        .size(32., 32.)
        .center()
        .radius(16.)
        .fill(if waiting { veil(0.10) } else { ink(WHITE) })
        .child(
            el().size(11., 11.)
                .radius(3.)
                .fill(ink(if waiting { MUTED } else { GROUND })),
        );
    let target = id.to_owned();
    button(face, format!("stop-{id}"), "Stop", false)
        .hover_fill(ink(ACCENT))
        .radius(16.)
        .help("Stop  ⌘.")
        .disabled(waiting || !s.online)
        .on_press(move |s: &mut State| s.stop(&target))
}

type DraftKey = (String, String);
pub(super) fn composer(s: &State, d: &TextEdit, key: DraftKey) -> El {
    let id = key.1.clone();
    let slot = col().w_full().px(20.).pb(14.).pt(6.).gap(5.);
    let (draft, target) = (key.clone(), id.clone());
    let who = find(s.crew(&key.0), &id);
    let dragged = s.dragged(&key).is_some();
    let to = if field(who, "called").is_empty() {
        "your planner"
    } else {
        field(who, "called")
    };
    let hint = if dragged {
        format!("Drop to show {to}")
    } else if let Some(pin) = s.pins.get(&key) {
        match pin.to.as_str() {
            _ if pin.on.is_some() => "What should change?".to_owned(),
            "" => format!("Ask {to} about it…"),
            name => format!("Ask {name} about it…"),
        }
    } else if s.artifacts.desk.is_some() {
        // Little room beside an open artifact.
        "Message…".to_owned()
    } else if !field(who, "called").is_empty() {
        format!("Message {}, or type / for a skill", field(who, "called"))
    } else if field(who, "parent").is_empty() {
        "Message your planner, or type / for a skill".to_owned()
    } else {
        format!("Message {}…", title(who))
    };
    let editor = prose(d, &format!("message-{id}"), &hint)
        .on_edit_opt(move |s: &mut State| s.drafts.get_mut(&draft))
        .on_submit(move |s: &mut State, _| s.message(&target));
    let editor = attach::pasting(editor, &key);
    let editor = area(skills::picking(editor, &format!("message-{id}")), 32., 8)
        .grow(1.)
        .min_w(0.);
    let target = id.clone();
    let model = model_menu::trigger(s, Some(key.clone()));
    // The controls stay on the last line as the message grows.
    let composer = line()
        .items_end()
        .w_full()
        .child(
            line().h(32.).child(
                button(
                    row()
                        .size(30., 30.)
                        .center()
                        .child(icon(&PLUS, 17.).color(ink(MUTED))),
                    format!("add-{id}"),
                    "Attach files",
                    false,
                )
                .help("Attach files")
                .radius(15.)
                .on_press({
                    let key = key.clone();
                    move |_: &mut State, tx: &mut Tx| attach::choose(tx, key.clone())
                }),
            ),
        )
        .child(editor)
        .child(line().h(32.).child(model).child(
            // With nothing written, the button is for what goes on: writing brings Send back.
            if !s.sendable(&key, &d.text) && s.can_stop(&id) && s.question(&id).is_none() {
                stop(s, &id)
            } else {
                send(
                    &format!("send-message-{id}"),
                    "Send message",
                    s.online && !s.busy && s.sendable(&key, &d.text),
                    move |s| s.message(&target),
                )
            },
        ));
    slot.child(
        attach::boxed(
            s,
            &key,
            col()
                .w_full()
                .children(result::pinned(s, &key))
                .child(composer)
                .children(vault::caught(s, &key)),
        )
        .key(format!("box-message-{id}"))
        .fill(ink(0).alpha(0.22))
        .border(
            if dragged { 1. } else { 0.5 },
            veil(if dragged { 0.42 } else { 0.11 }),
        )
        .radius(21.)
        .continuous_corners()
        .padding(5.),
    )
}
