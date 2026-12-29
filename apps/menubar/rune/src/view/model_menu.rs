use super::*;
use crate::planner::{Draft, Menu, available_at, model_name};

glyph!(CHECK, "M5 12L10 17L20 6");
const ROW: f32 = 30.;
const HEADING: f32 = 26.;

struct Choice<'a> {
    key: String,
    provider: &'a str,
    id: &'a str,
    name: &'a str,
    note: &'a str,
    checked: bool,
    enabled: bool,
}

struct Picker<'a, 'd> {
    drivers: Vec<&'a Value>,
    current: &'a Value,
    model: &'a str,
    effort: &'a str,
    levels: Vec<&'a str>,
    draft: Option<&'d Draft>,
    /// The agent that has the thread now (a draft's), and the model it runs with.
    owner: &'a str,
    own_model: &'a str,
    sandbox: &'a str,
}

impl<'a, 'd> Picker<'a, 'd> {
    fn new(s: &'a State, draft: Option<&'d Draft>) -> Self {
        let drivers: Vec<_> = rows(&s.options["drivers"]).iter().collect();
        let (mut owner, mut own_model, mut own_effort) = ("", "", "");
        let mut sandbox = s.sandbox();
        let (current, model, effort) = if let Some(k) = draft {
            let opts = s.message_options.get(k);
            (owner, own_model, own_effort) = s.runs_with(k);
            let place = field(find(&s.runs, &k.0), "sandbox");
            if !place.is_empty() {
                sandbox = place
            }
            let next = opts.and_then(|o| o.provider.as_deref()).unwrap_or(owner);
            // A thread whose own agent has no models to pick from (a scripted one) has no menu.
            let d = drivers
                .iter()
                .copied()
                .find(|d| !owner.is_empty() && d["provider"] == next)
                .unwrap_or(&Value::Null);
            // What it runs with means nothing to another agent.
            if next != owner {
                own_effort = ""
            }
            let model = if next == owner { own_model } else { "" };
            (
                d,
                opts.and_then(|o| o.model.as_deref()).unwrap_or(model),
                opts.and_then(|o| o.effort.as_deref()).unwrap_or(own_effort),
            )
        } else {
            let (_, model, effort) = s.planner_params();
            (s.planner(), model, effort)
        };
        let mut levels: Vec<_> = rows(&current["efforts"])
            .iter()
            .filter_map(Value::as_str)
            .collect();
        // A thread that has a level can change it, not go back to having none.
        let auto = if draft.is_some() {
            own_effort.is_empty()
        } else {
            current["effort"].is_null()
        };
        if !levels.is_empty() && auto {
            levels.insert(0, "")
        }
        if draft.is_none() && available_at(current, sandbox)["available"] == false {
            levels.clear()
        }
        Self {
            drivers,
            current,
            model: if draft.is_none() && model.is_empty() {
                field(current, "model")
            } else {
                model
            },
            effort: if draft.is_none() && effort.is_empty() {
                field(current, "effort")
            } else {
                effort
            },
            levels,
            draft,
            owner,
            own_model,
            sandbox,
        }
    }
    /// The thread's own agent: it is running there, whatever its login says now.
    fn own(&self, d: &Value) -> bool {
        self.draft.is_some() && d["provider"] == self.owner
    }
    fn choices(&self) -> Vec<Choice<'a>> {
        let mut result = Vec::new();
        for d in &self.drivers {
            let provider = field(d, "provider");
            let models = rows(&d["models"]);
            let default = models.is_empty()
                || (self.draft.is_some() && !(self.own(d) && !self.own_model.is_empty()));
            let enabled = self.own(d) || available_at(d, self.sandbox)["available"] != false;
            for m in default.then_some(&Value::Null).into_iter().chain(models) {
                let id = field(m, "id");
                let (name, note) = if !id.is_empty() {
                    (title(m), field(m, "note"))
                } else if self.draft.is_some() {
                    ("Default", title(d))
                } else {
                    (model_name(d, field(d, "model")), title(d))
                };
                result.push(Choice {
                    key: format!("model-{provider}-{id}"),
                    provider,
                    id,
                    name,
                    note,
                    checked: enabled
                        && self.current["provider"] == provider
                        && (models.is_empty() || self.model == id),
                    enabled,
                });
            }
        }
        result
    }
}

/// The models that match the search, by agent, and the row Return chooses: the best match until the
/// arrows move it.
fn found<'a>(p: &Picker<'a, '_>, menu: &Menu) -> (Vec<Choice<'a>>, String) {
    let query = search::fold(&menu.query.text);
    let mut found = vec![];
    for c in p.choices() {
        let agent = p
            .drivers
            .iter()
            .find(|d| d["provider"] == c.provider)
            .map_or("", |d| title(d));
        let folded = search::fold(&format!("{} {agent} {}", c.name, c.id));
        let score =
            query
                .split_whitespace()
                .try_fold(0, |sum, word| match search::rank(&folded, word) {
                    0 => None,
                    n => Some(sum + n),
                });
        if let Some(score) = score {
            found.push((score, c))
        }
    }
    let on = |key: &str| found.iter().any(|(_, c)| c.enabled && c.key == key);
    let cursor = if menu.query.text == menu.searched && on(&menu.cursor) {
        menu.cursor.clone()
    } else {
        found
            .iter()
            .filter(|(_, c)| c.enabled)
            .min_by_key(|(score, c)| (std::cmp::Reverse(*score), !c.checked))
            .map(|(_, c)| c.key.clone())
            .unwrap_or_default()
    };
    (found.into_iter().map(|f| f.1).collect(), cursor)
}

pub(crate) fn open(s: &mut State, draft: Option<Draft>) {
    let cursor = Picker::new(s, draft.as_ref())
        .choices()
        .into_iter()
        .filter(|c| c.enabled)
        .min_by_key(|c| !c.checked)
        .map(|c| c.key)
        .unwrap_or_default();
    s.model_menu = Some(Menu {
        draft,
        cursor,
        query: TextEdit::default(),
        searched: String::new(),
    });
    s.local_menu = false;
    s.branch_menu = None;
    s.lead_menu = None;
}
pub(super) fn open_planner(s: &mut State) {
    open(s, None)
}

fn close(s: &mut State, tx: &mut Tx) {
    tx.instant();
    if let Some(menu) = s.model_menu.take() {
        tx.focus(
            menu.draft
                .map_or_else(|| s.goal_field(), |k| format!("message-{}", k.1)),
            false,
        )
    }
}

/// A model to choose in search.
pub(super) struct Offer<'a> {
    pub draft: Option<Draft>,
    pub key: String,
    pub provider: &'a str,
    pub name: &'a str,
    pub note: &'a str,
    pub now: bool,
}
/// The models the thread in front can go on with, or those a new one can start with on Home.
pub(super) fn offers(s: &State) -> Vec<Offer<'_>> {
    let draft = match s.page {
        Page::Run if !s.panes.tabs.contains_key(s.focus()) => {
            Some((s.run_of(s.focus()).to_owned(), s.focus().to_owned()))
        }
        Page::Run | Page::Home => None,
        _ => return vec![],
    };
    let picker = Picker::new(s, draft.as_ref());
    if picker.current.is_null() {
        return vec![];
    }
    let choices = picker.choices();
    choices
        .into_iter()
        .filter(|c| c.enabled)
        .map(|c| Offer {
            draft: draft.clone(),
            key: c.key,
            provider: c.provider,
            name: c.name,
            note: c.note,
            now: c.checked,
        })
        .collect()
}
pub(super) fn pick(s: &mut State, draft: Option<Draft>, key: &str, tx: &mut Tx) {
    open(s, draft);
    choose(s, key, tx)
}
fn choose(s: &mut State, key: &str, tx: &mut Tx) {
    let Some(menu) = &s.model_menu else { return };
    let picker = Picker::new(s, menu.draft.as_ref());
    if let Some(c) = picker
        .choices()
        .into_iter()
        .find(|c| c.enabled && c.key == key)
    {
        let (provider, id) = (c.provider.to_owned(), c.id.to_owned());
        if let Some(k) = &menu.draft {
            let k = k.clone();
            let (owner, model, _) = s.runs_with(&k);
            let (owner, same) = (owner == provider, model == id);
            let before = s.message_options.get(&k).and_then(|o| o.provider.clone());
            let options = s.message_options.entry(k.clone()).or_default();
            let next = (!owner).then_some(provider);
            // Each agent has its own levels.
            if before != next {
                options.effort = None
            }
            // What it runs with already is nothing to ask for.
            options.model = (if owner { !same } else { !id.is_empty() }).then_some(id);
            options.provider = next;
        } else {
            s.pick_model(&provider, &id);
        }
        close(s, tx)
    }
}
fn effort(s: &mut State, value: &str) {
    if let Some(k) = s.model_menu.as_ref().and_then(|m| m.draft.as_ref()) {
        let k = k.clone();
        let own = s.runs_with(&k).2.to_owned();
        let options = s.message_options.entry(k).or_default();
        let own = if options.provider.is_some() { "" } else { &own };
        options.effort = (value != own).then(|| value.to_owned());
    } else {
        let provider = field(s.planner(), "provider").to_owned();
        s.pick_effort(&provider, value)
    }
}
pub(crate) fn key(s: &mut State, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = &s.model_menu else {
        return false;
    };
    let picker = Picker::new(s, menu.draft.as_ref());
    match event.key {
        Key::Escape | Key::Command('w') => close(s, tx),
        Key::Enter => {
            let (_, cursor) = found(&picker, menu);
            choose(s, &cursor, tx)
        }
        Key::Up | Key::Down => {
            let (rows, cursor) = found(&picker, menu);
            let rows: Vec<_> = rows.into_iter().filter(|c| c.enabled).collect();
            if !rows.is_empty() {
                let i = rows.iter().position(|c| c.key == cursor).unwrap_or(0);
                let step = if event.key == Key::Down {
                    1
                } else {
                    rows.len() - 1
                };
                let cursor = rows[(i + step) % rows.len()].key.clone();
                tx.scroll_into_view(cursor.clone());
                let menu = s.model_menu.as_mut().unwrap();
                menu.searched.clone_from(&menu.query.text);
                menu.cursor = cursor
            }
        }
        // While there are words to edit, the arrows move among them.
        Key::Left | Key::Right if !menu.query.text.is_empty() => return false,
        Key::Left | Key::Right => {
            let levels = picker.levels;
            if let Some(i) = levels.iter().position(|e| *e == picker.effort) {
                let j = if event.key == Key::Right {
                    (i + 1).min(levels.len() - 1)
                } else {
                    i.saturating_sub(1)
                };
                if i != j {
                    let next = levels[j].to_owned();
                    effort(s, &next)
                }
            }
        }
        _ => return false,
    }
    true
}

fn effort_label(value: &str) -> &str {
    match value {
        "" => "Auto",
        "minimal" => "Minimal",
        "low" => "Low",
        "medium" => "Medium",
        "high" => "High",
        "xhigh" => "Extra high",
        "max" => "Max",
        _ => value,
    }
}

fn anchor(draft: Option<&Draft>) -> String {
    draft.map_or_else(|| "planner".into(), |k| format!("agent-model-{}", k.1))
}

pub(super) fn trigger(s: &State, draft: Option<Draft>) -> El {
    let p = Picker::new(s, draft.as_ref());
    let d = p.current;
    if d.is_null() {
        return el();
    }
    let open_now = s.model_menu.as_ref().is_some_and(|m| m.draft == draft);
    let profile = if draft.is_none() && !s.profile.is_empty() {
        rows(&s.profiles["profiles"])
            .iter()
            .find(|v| v["name"] == s.profile)
    } else {
        None
    };
    let provider = field(profile.unwrap_or(d), "provider");
    let model = profile.map_or_else(|| model_name(d, p.model), title);
    let prefix = if draft.is_some() {
        "Next model"
    } else {
        "Planner"
    };
    let mut name = format!("{prefix}: {}, {model}", title(profile.unwrap_or(d)));
    let mut chip = line()
        .gap(6.)
        .px(7.)
        .h(26.)
        .max_w(if draft.is_some() { 155. } else { 220. })
        .child(marks::provider(provider, 13.));
    // fx's mark is its name.
    if (provider, model) != ("fx", "fx") {
        chip = chip.child(label(model, 12.5, 400., WHITE).shrink().min_w(0.))
    }
    if !p.levels.is_empty() && profile.is_none() {
        name.push_str(&format!(", {} effort", effort_label(p.effort)));
        if !p.effort.is_empty() {
            let levels: Vec<_> = p.levels.iter().filter(|e| !e.is_empty()).collect();
            let mut bars = row().items_end().gap(1.5).h(11.);
            let active = levels.iter().position(|v| **v == p.effort).unwrap_or(0);
            for i in 0..levels.len() {
                let lit = i <= active;
                bars = bars.child(
                    el().size(2., 3. + i as f32 * 8. / (levels.len().max(2) - 1) as f32)
                        .radius(1.)
                        .fill(ink(if lit { WHITE } else { 0x74747c })),
                );
            }
            chip = chip.child(bars)
        }
    }
    let id = anchor(draft.as_ref());
    button(chip, id, &name, open_now)
        .shrink()
        .radius(13.)
        .opacity(
            if draft.is_none() && available_at(d, p.sandbox)["available"] == false {
                0.55
            } else {
                1.
            },
        )
        .help(name)
        .on_press(move |s: &mut State, tx: &mut Tx| {
            open(s, draft.clone());
            tx.focus("model-query", false);
            if let Some(m) = &s.model_menu {
                tx.scroll_into_view(m.cursor.clone())
            }
        })
}

fn section(name: &str) -> El {
    label(name, 11., 610., MUTED)
        .role("heading")
        .label(name.to_owned())
}

fn segments(p: &Picker) -> El {
    let mut group = row()
        .w_full()
        .padding(2.)
        .radius(7.)
        .fill(ink(0x151518))
        .role("radiogroup")
        .label("Effort");
    let count = p.levels.len();
    for level in &p.levels {
        let selected = *level == p.effort;
        let value = level.to_string();
        let name = effort_label(level);
        let short = match (*level, count) {
            ("xhigh", 6..) => "X-High",
            ("medium", 7..) => "Med",
            ("minimal", 6..) => "Min",
            _ => name,
        };
        group = group.child(
            button(
                row().w(0.).grow(1.).h(23.).center().child(
                    label(
                        short,
                        if count >= 6 { 11. } else { 11.5 },
                        500.,
                        if selected { WHITE } else { MUTED },
                    )
                    .shrink(),
                ),
                format!("effort-{level}"),
                name,
                false,
            )
            .role("radio")
            .checked(selected)
            .help(name.to_owned())
            .radius(5.)
            .fill(ink(if selected { 0x48484f } else { 0x151518 }))
            .on_press(move |s: &mut State| effort(s, &value)),
        );
    }
    col()
        .w_full()
        .padding(5.)
        .gap(6.)
        .child(el().w_full().h(1.).fill(ink(0x39393e)))
        .child(line().px(4.).child(section("Effort")))
        .child(group)
}

fn item(c: Choice, cursor: &str) -> El {
    let on = c.key == cursor;
    let name = format!("{}, {}", c.name, c.note);
    let mut content = line()
        .w_full()
        .h(ROW)
        .pl(27.)
        .pr(8.)
        .child(label(c.name, 12.5, 470., if on { WHITE } else { MUTED }).shrink())
        .child(space())
        .child(label(c.note, 11.5, 430., DIM).shrink());
    if c.checked {
        content = content.child(icon(&CHECK, 13.).color(ink(WHITE)))
    }
    let row = button(content, &c.key, &name, on)
        .role("option")
        .a11y_selected(c.checked)
        .focusable(false)
        .radius(6.)
        .disabled(!c.enabled);
    if !c.enabled {
        return row.opacity(0.4);
    }
    row.on_press(move |s: &mut State, tx: &mut Tx| choose(s, &c.key, tx))
}

pub(super) fn overlay(s: &State, menu: &Menu, cx: &Cx<State>) -> El {
    let draft = menu.draft.as_ref();
    let p = Picker::new(s, draft);
    let (choices, cursor) = found(&p, menu);
    let searching = !menu.query.text.trim().is_empty();
    let mut list = col()
        .key("model-list")
        .role("listbox")
        .label("Models")
        .w_full()
        .grow(1.)
        .shrink()
        .min_h(0.)
        .scroll(ScrollSpec::default());
    if choices.is_empty() {
        list = list.child(line().h(ROW).px(8.).child(sub("No model matches")))
    }
    // As tall as the whole list needs, whatever is typed: the search field doesn't move under the caret.
    let mut height = p.choices().len() as f32 * ROW;
    let mut choices = choices.into_iter().peekable();
    for d in &p.drivers {
        let provider = field(d, "provider");
        let place = available_at(d, p.sandbox);
        let missing = !p.own(d) && place["available"] == false;
        height += HEADING + if missing { 18. } else { 0. };
        if searching && choices.peek().is_none_or(|c| c.provider != provider) {
            continue;
        }
        list = list.child(
            line()
                .h(HEADING)
                .gap(6.)
                .px(8.)
                .child(marks::provider(provider, 13.))
                .child(section(title(d))),
        );
        if missing {
            let reason = field(place, "reason");
            list = list.child(
                text(
                    if reason.is_empty() {
                        "Unavailable"
                    } else {
                        reason
                    }
                    .to_owned(),
                )
                .font(TextStyle::new(11.5, 400.))
                .color(ink(MUTED))
                .w_full()
                .px(8.)
                .wrap(),
            );
        }
        while let Some(c) = choices.next_if(|c| c.provider == provider) {
            list = list.child(item(c, &cursor));
        }
    }
    let (width, effort) = if p.levels.is_empty() {
        (260., 0.)
    } else {
        (340., 66.)
    };
    let height = 53. + height.clamp(ROW, 300.) + effort;
    let query = input(&menu.query, "model-query", "Find a model…")
        .single_line()
        .on_edit_opt(|s: &mut State| s.model_menu.as_mut().map(|m| &mut m.query));
    let mut card = dropdown(
        cx,
        "model-menu",
        &anchor(draft),
        width,
        true,
        draft.is_some(),
        height,
    )
    .role("dialog")
    .label(if draft.is_some() {
        "Agent and model"
    } else {
        "Planner model"
    })
    .h(height)
    .modal_tx(true, close)
    .on_key_preview(key)
    .child(
        line()
            .w_full()
            .h(38.)
            .gap(6.)
            .px(8.)
            .child(icon(&SEARCH, 14.).color(ink(DIM)))
            .child(query),
    )
    .child(el().w_full().h(1.).fill(veil(0.08)))
    .child(el().h(4.))
    .child(list);
    if !p.levels.is_empty() {
        card = card.child(segments(&p))
    }
    card
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn explicit_draft_reset_is_not_the_providers_configured_value() {
        let mut s = State::default();
        s.run = "run".into();
        s.agents = vec![json!({"id":"worker","provider":"codex","model":"second","effort":"high"})];
        s.options = json!({"drivers":[{"provider":"codex","label":"Codex","model":"first","effort":"medium",
            "models":[{"id":"first"},{"id":"second"}],"efforts":["low","medium","high"]}]});
        let k = ("run".to_owned(), "worker".to_owned());
        let picker = Picker::new(&s, Some(&k));
        assert_eq!((picker.model, picker.effort), ("second", "high"));
        let options = s.message_options.entry(k.clone()).or_default();
        options.model = Some(String::new());
        options.effort = Some(String::new());
        assert_eq!(Picker::new(&s, Some(&k)).effort, "");
        s.message_options.clear();
        // It has a model and a level: it can change them, not go back to having none.
        let own = Picker::new(&s, Some(&k));
        assert!(!own.levels.contains(&"") && own.choices().iter().all(|c| !c.id.is_empty()));
        s.agents = vec![json!({"id":"worker","provider":"codex"})];
        let bare = Picker::new(&s, Some(&k));
        assert!(bare.levels.contains(&""));
        assert_eq!(
            bare.choices().iter().find(|c| c.checked).unwrap().name,
            "Default"
        );
        let planner = Picker::new(&s, None);
        assert_eq!((planner.model, planner.effort), ("first", "medium"));
        assert!(!planner.levels.contains(&""));
    }
}
