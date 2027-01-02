//! What people can do in a shared app: what it needs to run online, who may do what when the person wants limits, and
//! what somebody wants to do that waits for the person's yes.
use super::artifact::{BACK, act, badge, name};
use super::share::{answered, card, emails, first, person, plain, rule, small, top};
use super::*;
use serde_json::json;

const HOW: [(&str, &str); 3] = [("yes", "Yes"), ("ask", "Ask me"), ("no", "No")];

/// Everybody's, or one person's.
fn rule_of<'a>(share: &'a Value, action: &str, who: Option<&str>) -> &'a str {
    let r = &share["rules"][action];
    let all = match field(r, "all") {
        "" => "yes",
        v => v,
    };
    match who.map(|e| field(&r["people"], e)) {
        Some(v) if !v.is_empty() => v,
        _ => all,
    }
}
fn said(how: &str) -> &'static str {
    HOW.iter().find(|h| h.0 == how).map_or("Yes", |h| h.1)
}
/// How a thing stands, in a few words: "Yes, Leo can’t".
fn stands(share: &Value, action: &str) -> String {
    let all = rule_of(share, action, None);
    let other: Vec<_> = emails(share)
        .into_iter()
        .filter(|e| rule_of(share, action, Some(e)) != all)
        .collect();
    match other[..] {
        [] => said(all).into(),
        [one] => {
            let who = first(one);
            match rule_of(share, action, Some(one)) {
                "no" => format!("{}, {who} can’t", said(all)),
                "ask" => format!("{}, {who} asks", said(all)),
                _ => format!("{}, {who} can", said(all)),
            }
        }
        ref all_ => format!("{}, {} differ", said(all), all_.len()),
    }
}
/// The services it changes as the person, by name.
fn changes(a: &Value) -> Vec<&str> {
    rows(&a["uses"])
        .iter()
        .filter(|u| u["on"] == true && u["change"] == true)
        .map(|u| field(u, "name"))
        .collect()
}
fn joined(all: &[&str]) -> String {
    match all {
        [] => String::new(),
        [one] => (*one).to_owned(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}
fn two(title: &str, about: &str) -> El {
    col()
        .w(0.)
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(1.)
        .child(label(title, 13.5, 520., WHITE))
        .child(small(about, MUTED))
}
fn head(words: &str) -> El {
    label(words, 12.5, 480., MUTED)
}

/// What an app gets online when it is shared, before it is. Nothing for a page, which needs nothing.
pub(super) fn needs(s: &State, id: &str) -> Vec<El> {
    let a = s.artifact(id);
    if a["online"] != true {
        return vec![];
    }
    let mut all = col()
        .w_full()
        .gap(8.)
        .role("list")
        .label("What it needs online");
    let mut any = false;
    if a["lists"] == true {
        any = true;
        all = all.child(
            line()
                .w_full()
                .child(two("A place for its lists", "What is there now goes along")),
        )
    }
    for u in rows(&a["uses"]).iter().filter(|u| u["on"] == true) {
        any = true;
        all = all.child(line().w_full().child(two(
            &format!("Your {} key", field(u, "name")),
            if u["change"] == true {
                "Reads and changes things there, as you"
            } else {
                "Only to read"
            },
        )))
    }
    if any {
        vec![head("What it needs online"), all]
    } else {
        vec![]
    }
}

/// What people can do in it: everything, until the person limits something.
pub(super) fn list(s: &State, share: &Value, id: &str) -> Vec<El> {
    let a = s.artifact(id);
    let does = rows(&a["does"]);
    if a["online"] != true || does.is_empty() {
        return vec![];
    }
    let limited = share["rules"].as_object().is_some_and(|r| !r.is_empty());
    let open = s.sharing.limits.as_ref().is_some_and(|l| l.0 == id);
    let to = id.to_owned();
    if !limited && !open {
        let who = match emails(share)[..] {
            [one] => format!("{} can use everything on it", first(one)),
            _ => "They can use everything on it".into(),
        };
        let what = changes(a);
        let about = if what.is_empty() {
            "What they do is kept with it".into()
        } else {
            format!("It changes {} as you", joined(&what))
        };
        return vec![
            line().w_full().gap(10.).child(two(&who, &about)).child(
                act("share-limit".into(), "Limit", false)
                    .on_press(move |s: &mut State| s.sharing.limits = Some((to.clone(), None))),
            ),
        ];
    }
    let mut all = col()
        .key("share-limits")
        .w_full()
        .gap(2.)
        .role("list")
        .label("What they can do");
    for d in does {
        let (action, about) = (field(d, "name").to_owned(), plain(field(d, "about")));
        let how = stands(share, &action);
        let to = id.to_owned();
        let key = format!("limit-{action}");
        all = all.child(
            button(
                line()
                    .w_full()
                    .h(32.)
                    .gap(8.)
                    .child(
                        label(&about, 13.5, 480., WHITE)
                            .w(0.)
                            .grow(1.)
                            .shrink()
                            .min_w(0.),
                    )
                    .child(label(&how, 12.5, 480., MUTED))
                    .child(icon(&DOWN, 11.).color(ink(DIM))),
                key,
                format!("{about}: {how}"),
                false,
            )
            .w_full()
            .radius(7.)
            .hover_fill(veil(0.04))
            .on_press(move |s: &mut State| {
                s.sharing.limits = Some((to.clone(), Some(action.clone())))
            }),
        )
    }
    if does.len() > 7 {
        all = all.h(238.).scroll(ScrollSpec::default())
    }
    vec![head("What they can do"), all]
}
fn choice(share: &Value, id: &str, action: &str, who: Option<&str>, off: bool) -> El {
    let now = rule_of(share, action, who);
    let mut group = row()
        .padding(2.)
        .radius(7.)
        .fill(ink(0x2a2a2c))
        .role("radiogroup")
        .label(who.unwrap_or("Everyone").to_owned());
    for (how, words) in HOW {
        let (id, action, email) = (id.to_owned(), action.to_owned(), who.map(str::to_owned));
        let on = how == now;
        group = group.child(
            button(
                row().h(23.).px(9.).center().child(label(
                    words,
                    12.,
                    500.,
                    if on { WHITE } else { MUTED },
                )),
                format!("rule-{}-{how}", who.unwrap_or("all")),
                words,
                false,
            )
            .role("radio")
            .checked(on)
            .radius(5.)
            .fill(ink(if on { 0x5a5a5e } else { 0x2a2a2c }))
            .disabled(off)
            .on_press(move |s: &mut State| s.set_rule(&id, &action, email.as_deref(), how)),
        )
    }
    group
}
/// One thing, person by person, in place of the panel.
pub(super) fn one(s: &State, share: &Value, id: &str) -> Option<Vec<El>> {
    let (of, action) = s.sharing.limits.as_ref()?;
    let action = action.as_ref().filter(|_| of == id)?;
    let d = rows(&s.artifact(id)["does"])
        .iter()
        .find(|d| field(d, "name") == action)?;
    let off = s.busy_with(&format!("rules/{id}")) || !s.online;
    let (to, people) = (id.to_owned(), emails(share));
    let many = people.len();
    let mut all = col().w_full().gap(10.).child(
        line()
            .w_full()
            .gap(10.)
            .child(label("Everyone", 13.5, 520., WHITE).grow(1.))
            .child(choice(share, id, action, None, off)),
    );
    for email in people {
        all = all.child(
            line()
                .w_full()
                .gap(9.)
                .child(person(email, 24.))
                .child(
                    label(email, 13., 450., WHITE)
                        .w(0.)
                        .grow(1.)
                        .shrink()
                        .min_w(0.),
                )
                .child(choice(share, id, action, Some(email), off)),
        )
    }
    if many > 5 {
        all = all.h(232.).scroll(ScrollSpec::default())
    }
    let mut out = vec![
        line()
            .w_full()
            .gap(6.)
            .child(tool("limit-back", "Back", &BACK, false, move |s| {
                s.sharing.limits = Some((to.clone(), None))
            }))
            .child(
                label(plain(field(d, "about")), 14., 570., WHITE)
                    .w(0.)
                    .grow(1.)
                    .shrink()
                    .min_w(0.),
            ),
        rule(),
        all,
    ];
    if let Some(w) = s.sharing.wrong.get(&format!("rules/{id}")) {
        out.push(small(w.clone(), AMBER))
    }
    Some(out)
}

/// An agent proposes who may do what: only the person sets it.
pub(super) fn ask(s: &State, a: &Value) -> El {
    let id = field(a, "id").to_owned();
    let page = s.artifact(field(a, "artifactId"));
    let called = name(page);
    match field(a, "state") {
        "allowed" => return answered(&id, &format!("Limits set on {called}"), true),
        "declined" => return answered(&id, &format!("Nothing changed on {called}"), false),
        _ => (),
    }
    let title = format!("Who can do what on {called}");
    let wrong = s.sharing.wrong.get(&format!("ask/{id}"));
    let about = wrong.map_or("This is what changes", String::as_str);
    let mut all = col().w_full().gap(8.);
    for (action, r) in a["rules"].as_object().into_iter().flatten() {
        let words = rows(&page["does"])
            .iter()
            .find(|d| field(d, "name") == action)
            .map_or_else(|| plain(action), |d| plain(field(d, "about")));
        let mut line_of = |mark: Option<El>, who: &str, how: &str| {
            let row = line()
                .w_full()
                .gap(9.)
                .children(mark)
                .child(two(&words, who))
                .child(label(said(how), 13., 560., WHITE));
            all = std::mem::replace(&mut all, col()).child(row)
        };
        if let Some(how) = r["all"].as_str() {
            line_of(None, "Everyone", how)
        }
        // By their whole address: that is what is being decided.
        for (email, how) in r["people"].as_object().into_iter().flatten() {
            line_of(
                Some(person(email, 24.)),
                email,
                how.as_str().unwrap_or_default(),
            )
        }
    }
    let going = s.busy_with(&format!("ask/{id}")) || !s.online;
    let (yes, no) = (id.clone(), id.clone());
    card(&id, &title)
        .child(top(
            badge(32.),
            &title,
            about,
            if wrong.is_some() { AMBER } else { MUTED },
        ))
        .child(all)
        .child(
            line()
                .gap(8.)
                .child(
                    act(format!("share-yes-{id}"), "Yes, set it", true)
                        .disabled(going)
                        .on_press(move |s: &mut State| s.decide_share(&yes, true)),
                )
                .child(
                    act(format!("share-no-{id}"), "No", false)
                        .disabled(going)
                        .on_press(move |s: &mut State| s.decide_share(&no, false)),
                ),
        )
}

/// What somebody wants to do, as the app asks it: "Mark Orbit rollout as won?". An app that has no words for it is taken at
/// what it says the action does. What they sent is never part of it: they could write anything there.
pub(super) fn asks(x: &Value) -> String {
    let says = plain(field(x, "says"));
    if says.is_empty() {
        plain(field(x, "about"))
    } else {
        says
    }
}
/// What they sent, in their words, when the app has none.
fn sent(x: &Value) -> Option<String> {
    let of = plain(field(x, "of"));
    (field(x, "says").is_empty() && !of.is_empty()).then(|| format!("They sent: {of}"))
}
/// One of several: what it does, and what tells it from the others.
fn one_of(x: &Value) -> String {
    let of = plain(field(x, "of"));
    if field(x, "says").is_empty() && !of.is_empty() {
        format!("{}: {of}", asks(x))
    } else {
        asks(x)
    }
}
/// The same person's requests for the same thing are one question.
fn alike<'a>(share: &'a Value, x: &Value) -> Vec<&'a Value> {
    rows(&share["asked"])
        .iter()
        .filter(|y| {
            field(y, "email") == field(x, "email") && field(y, "action") == field(x, "action")
        })
        .collect()
}
pub(super) fn leads(share: &Value, x: &Value) -> bool {
    alike(share, x)
        .first()
        .is_some_and(|y| field(y, "id") == field(x, "id"))
}
/// All of them in one line: "Mark Orbit rollout as won?", or "Ana asks for 4 things".
pub(super) fn says(share: &Value, x: &Value) -> String {
    match alike(share, x).len() {
        0 | 1 => asks(x),
        n => format!("{} asks for {n} things", first(field(x, "email"))),
    }
}
fn as_you(a: &Value) -> Option<String> {
    let what = changes(a);
    (!what.is_empty()).then(|| format!("It may change {} as you.", joined(&what)))
}
/// For the page, which asks each on its own row (talks.js.txt).
pub(super) fn on_page(s: &State, id: &str) -> Vec<Value> {
    let (share, a) = (s.share(id), s.artifact(id));
    rows(&share["asked"])
        .iter()
        .map(|x| {
            let (of, email) = (field(x, "id"), field(x, "email"));
            let who = first(email);
            let mut about = format!("{who} asks.");
            if let Some(of) = sent(x) {
                about += &format!(" {of}.")
            }
            if let Some(more) = as_you(a) {
                about += &format!(" {more}")
            }
            let all = alike(share, x);
            json!({"id":of,"part":x["part"],"state":"wish","at":x["at"],"unread":true,
                "messages":[{"from":"visitor","name":who,"text":asks(x),"at":x["at"],"tone":format!("#{:06x}", super::share::tone(email))}],
                "wish":{"title":asks(x),"pin":"Asks you","about":about,"many":all.len(),"ids":all.iter().map(|y| field(y, "id")).collect::<Vec<_>>(),
                    "all":all.iter().map(|y| one_of(y)).collect::<Vec<_>>(),
                    "busy":s.busy_with(&format!("asked/{of}")),"bad":s.sharing.wrong.get(&format!("asked/{of}"))}})
        })
        .collect()
}
/// The same where everything that waits is listed.
pub(super) fn wish(s: &State, a: &Value, x: &Value, shell: El) -> El {
    let (of, id) = (field(a, "id").to_owned(), field(x, "id").to_owned());
    let all = alike(s.share(&of), x);
    let many = all.len();
    let mut about = format!("{}, on {}", first(field(x, "email")), name(a));
    if let Some(more) = as_you(a) {
        about += &format!(". {more}")
    }
    if let (1, Some(of)) = (many, sent(x)) {
        about += &format!(". {of}")
    }
    let seen: Vec<String> = all.iter().map(|y| field(y, "id").to_owned()).collect();
    let off = all
        .iter()
        .any(|y| s.busy_with(&format!("asked/{}", field(y, "id"))))
        || !s.online;
    let wrong = all
        .iter()
        .find_map(|y| s.sharing.wrong.get(&format!("asked/{}", field(y, "id"))));
    let go = |how: &'static str| {
        let (of, id, seen) = (of.clone(), id.clone(), seen.clone());
        move |s: &mut State| s.decide_wishes(&of, &id, how, &seen)
    };
    let (yes, no) = if many > 1 {
        ("all", "none")
    } else {
        ("yes", "no")
    };
    let mut words = two(&says(s.share(&of), x), &about);
    if many > 1 {
        let mut list = col().w_full().pt(7.).gap(5.).role("list");
        for y in all.iter().take(5) {
            list = list.child(label(one_of(y), 13.5, 450., WHITE).role("listitem"))
        }
        if many > 5 {
            list = list.child(small(format!("and {} more", many - 5), MUTED))
        }
        words = words.child(list)
    }
    shell
        .child(
            line()
                .w_full()
                .items_start()
                .gap(11.)
                .child(person(field(x, "email"), 26.))
                .child(words),
        )
        .child(
            row().w_full().pl(37.).child(
                line()
                    .gap(8.)
                    .child(
                        act(
                            format!("asked-yes-{id}"),
                            if many > 1 { "Yes to all" } else { "Yes" },
                            true,
                        )
                        .disabled(off)
                        .on_press(go(yes)),
                    )
                    .child(
                        act(
                            format!("asked-no-{id}"),
                            if many > 1 { "No to all" } else { "No" },
                            false,
                        )
                        .disabled(off)
                        .on_press(go(no)),
                    )
                    .child(
                        button(
                            row().h(28.).px(6.).center().child(label(
                                "Yes, and stop asking",
                                12.5,
                                480.,
                                MUTED,
                            )),
                            format!("asked-always-{id}"),
                            "Yes, and stop asking",
                            false,
                        )
                        .radius(7.)
                        .hover_fill(veil(0.05))
                        .help(format!(
                            "{} can do this from now on",
                            first(field(x, "email"))
                        ))
                        .disabled(off)
                        .on_press(go("always")),
                    ),
            ),
        )
        .children(wrong.map(|w| small(w.clone(), AMBER)))
}

impl State {
    /// It shows at once; what the daemon answers takes its place.
    fn set_rule(&mut self, id: &str, action: &str, who: Option<&str>, how: &str) {
        let key = format!("rules/{id}");
        if self.busy_with(&key) {
            return;
        }
        let r = match who {
            Some(e) => json!({"people":{e:how}}),
            None => json!({"all":how}),
        };
        let path = format!("artifacts/{}/share/rules", crate::model::seg(id));
        self.share_send(key, "PUT", path, json!({"rules":{action:r}}));
        let share = (self.sharing.all.iter_mut()).find(|s| field(s, "artifactId") == id);
        if let Some(share) = share {
            if !share["rules"].is_object() {
                share["rules"] = json!({})
            }
            if !share["rules"][action].is_object() {
                share["rules"][action] = json!({})
            }
            let at = &mut share["rules"][action];
            match who {
                Some(e) => {
                    if !at["people"].is_object() {
                        at["people"] = json!({})
                    }
                    at["people"][e] = json!(how)
                }
                None => at["all"] = json!(how),
            }
        }
    }
    /// yes or no to one; all, none or always: to everything like it that waits too, as far as the person saw it (`seen`).
    pub(super) fn decide_wishes(&mut self, of: &str, id: &str, how: &str, seen: &[String]) {
        let share = self.share(of);
        let Some(x) = rows(&share["asked"]).iter().find(|x| field(x, "id") == id) else {
            return;
        };
        let all: Vec<String> = match how {
            "yes" | "no" => vec![id.to_owned()],
            _ => alike(share, x)
                .iter()
                .map(|y| field(y, "id").to_owned())
                .filter(|y| y == id || seen.contains(y))
                .collect(),
        };
        for (i, id) in all.iter().enumerate() {
            self.decide_wish(
                of,
                id,
                !matches!(how, "no" | "none"),
                how == "always" && i == 0,
            )
        }
        self.show_work()
    }
    fn decide_wish(&mut self, of: &str, id: &str, allow: bool, always: bool) {
        let path = format!(
            "artifacts/{}/asked/{}",
            crate::model::seg(of),
            crate::model::seg(id)
        );
        let body = if always {
            json!({"allow":allow,"always":true})
        } else {
            json!({"allow":allow})
        };
        self.share_send(format!("asked/{id}"), "POST", path, body)
    }
}
