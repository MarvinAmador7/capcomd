//! Replies show as fast as they can be followed. Words that arrive as they are written flow in; a
//! long piece that arrives at once is there at once. Nobody waits for text that is already here.
use crate::model::{State, field, rows};
use rune::Tx;
use serde_json::{Map, Value};
use std::collections::HashMap;

/// One reply being written out.
pub struct Reply {
    pub agent: String,
    /// The letters on screen.
    pub shown: f64,
    /// The last piece was a long one: it opens at once instead of being written out.
    pub whole: bool,
    /// Its first few words wait for more, so that a line never stops halfway in.
    pub held: bool,
}
#[derive(Default)]
pub struct Pace {
    pub replies: HashMap<String, Reply>,
    /// Agents that finished a reply a moment ago, and when that moment is over.
    pub answered: HashMap<String, f64>,
    clock: f64,
}

/// The letters a reply starts with.
const FIRST: f64 = 40.;
/// Seconds after a reply in which its agent has nothing new to announce.
const CLOSING: f64 = 2.5;

/// A piece with this many letters is a block to read, not words being written.
const BLOCK: f64 = 400.;
/// Letters a second, for a piece with this many still to come: a fraction of a second in all.
fn speed(left: f64) -> f64 {
    (left * 10.).max(400.)
}

/// The parts of a message that hold words, in reading order.
const PARTS: [&str; 5] = ["header", "children", "items", "blocks", "rows"];

/// How many letters a message shows.
pub fn letters(v: &Value) -> usize {
    match v {
        Value::Array(all) => all.iter().map(letters).sum(),
        Value::Object(o) => {
            o.get("text")
                .and_then(Value::as_str)
                .map_or(0, |t| t.chars().count())
                + PARTS
                    .iter()
                    .filter_map(|k| o.get(*k))
                    .map(letters)
                    .sum::<usize>()
        }
        _ => 0,
    }
}
/// The blocks of a message, up to `left` letters.
pub fn cut(v: &Value, left: &mut usize) -> Option<Value> {
    if *left == 0 {
        return None;
    }
    match v {
        Value::Array(all) => {
            let some: Vec<_> = all.iter().map_while(|v| cut(v, left)).collect();
            (!some.is_empty() || all.is_empty()).then_some(Value::Array(some))
        }
        Value::Object(o) if field(v, "t") == "table" => {
            // Whole rows: a cell alone would take the width of the table.
            let mut out = o.clone();
            *left = left.saturating_sub(letters(&v["header"]));
            let whole = |row: &&Value| {
                let on = *left > 0;
                *left = left.saturating_sub(letters(row));
                on
            };
            let some = rows(&v["rows"]).iter().take_while(whole).cloned();
            out.insert("rows".into(), Value::Array(some.collect()));
            Some(Value::Object(out))
        }
        Value::Object(o) => {
            let mut out = Map::new();
            for (k, part) in o {
                if k != "text" && !PARTS.contains(&&**k) {
                    out.insert(k.clone(), part.clone());
                }
            }
            if let Some(t) = o.get("text").and_then(Value::as_str) {
                out.insert("text".into(), start(t, left)?.into());
            }
            for k in PARTS {
                if let Some(part) = o.get(k) {
                    out.insert(k.into(), cut(part, left)?);
                }
            }
            Some(Value::Object(out))
        }
        other => Some(other.clone()),
    }
}
/// The first `left` letters of a text, without half a word at the end.
fn start<'a>(t: &'a str, left: &mut usize) -> Option<&'a str> {
    let Some((end, next)) = t.char_indices().nth(*left) else {
        *left -= t.chars().count();
        return Some(t);
    };
    *left = 0;
    let some = &t[..end];
    if next.is_whitespace() {
        return Some(some);
    }
    some.rfind(char::is_whitespace).map(|i| &some[..i])
}

impl State {
    /// A revision of an item is about to be stored.
    pub fn hear_reply(&mut self, agent: &str, item: &Value) {
        let id = field(item, "id");
        if field(item, "kind") != "say"
            || self.pace.replies.contains_key(id)
            || crate::view::is_verdict(item)
        {
            return;
        }
        let before = self
            .items
            .get(agent)
            .and_then(|all| all.iter().find(|v| v["id"] == item["id"]));
        // One that was finished already only changed.
        if before.is_some_and(|v| v["status"] != "open") {
            return;
        }
        let shown = before.map_or(0, length) as f64;
        let reply = Reply {
            agent: agent.into(),
            shown,
            whole: false,
            held: shown == 0. && field(item, "status") == "open" && (length(item) as f64) < FIRST,
        };
        self.pace.replies.insert(id.into(), reply);
    }
    pub fn writing(&self, agent: &str) -> bool {
        let mut replies = self.pace.replies.values();
        replies.any(|r| r.agent == agent && !r.held)
    }
    /// Whether a reply is being written out, word by word.
    pub fn flows(&self, item: &Value) -> bool {
        let reply = self.pace.replies.get(field(item, "id"));
        reply.is_some_and(|r| !r.whole)
    }
    /// Whether a reply is still too short to show.
    pub fn held(&self, item: &Value) -> bool {
        let reply = self.pace.replies.get(field(item, "id"));
        reply.is_some_and(|r| r.held)
    }
    /// The letters on screen of a reply that is still being written out.
    pub fn written(&self, item: &Value) -> Option<usize> {
        let reply = self.pace.replies.get(field(item, "id"))?;
        Some(reply.shown as usize)
    }
}
pub fn length(item: &Value) -> usize {
    match rows(&item["blocks"]) {
        [] => field(item, "text").chars().count(),
        _ => letters(&item["blocks"]),
    }
}
/// The item as far as it is written.
pub fn so_far(item: &Value, shown: usize) -> Value {
    let mut out = item.clone();
    let mut left = shown;
    if rows(&item["blocks"]).is_empty() {
        out["text"] = start(field(item, "text"), &mut left).unwrap_or("").into();
    } else {
        out["blocks"] = cut(&item["blocks"], &mut left).unwrap_or_default();
    }
    out
}

/// The growth stack of an agent's thread.
pub fn stack(agent: &str) -> String {
    format!("past-{agent}")
}
/// Runs at the start of each frame: writes a little more.
pub fn tick(s: &mut State, clock: f64, tx: &mut Tx) -> bool {
    if let Some(thread) = s.to_latest.take() {
        tx.scroll_to_bottom(thread)
    }
    let shown = crate::view::artifact::tick(s, tx);
    if s.pace.replies.is_empty() && s.pace.answered.is_empty() {
        return shown;
    }
    let dt = (clock - s.pace.clock).clamp(0., 0.05);
    let (mut changed, mut waiting) = (false, false);
    let State { pace, items, .. } = s;
    let Pace {
        replies,
        answered,
        clock: last,
    } = pace;
    *last = clock;
    replies.retain(|id, reply| {
        let Some(all) = items.get(&reply.agent) else {
            return false;
        };
        let Some(i) = all.iter().rposition(|v| field(v, "id") == id) else {
            return false;
        };
        let total = length(&all[i]) as f64;
        let left = total - reply.shown;
        if reply.held {
            if total < FIRST && i + 1 == all.len() && all[i]["status"] == "open" {
                return true;
            }
            reply.held = false;
            changed = true;
        }
        if left > 0. {
            changed |= dt > 0.;
            // Something after it, or a long piece: all of it, now.
            if left >= BLOCK || i + 1 < all.len() {
                reply.whole = left >= BLOCK;
                reply.shown = total;
                changed = true;
            } else {
                reply.whole &= left < 1.;
                reply.shown = (reply.shown + speed(left) * dt).min(total);
            }
            tx.grow_visible_tail(stack(&reply.agent));
        }
        let more = reply.shown < total;
        waiting |= more;
        let keep = more || all[i]["status"] == "open";
        if !keep {
            changed = true;
            answered.insert(reply.agent.clone(), clock + CLOSING);
        }
        keep
    });
    answered.retain(|_, until| {
        let keep = *until > clock;
        changed |= !keep;
        keep
    });
    if let Some(next) = answered.values().copied().reduce(f64::min) {
        tx.wake_after(std::time::Duration::from_secs_f64(next - clock))
    }
    if waiting {
        tx.wake_after(std::time::Duration::from_millis(8))
    }
    changed || shown
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_reply_is_cut_between_words_and_keeps_its_shape() {
        let blocks = json!([
            {"t":"paragraph","children":[{"t":"text","text":"Two "},{"t":"strong","children":[{"t":"text","text":"bold words"}]}]},
            {"t":"list","ordered":false,"items":[{"checked":null,"blocks":[{"t":"paragraph","children":[{"t":"text","text":"One"}]}]}]},
            {"t":"table","header":[[{"t":"text","text":"A"}]],"rows":[[[{"t":"text","text":"b"}]],[[{"t":"text","text":"c"}]]]}]);
        let at = |n: usize| cut(&blocks, &mut n.clone()).unwrap_or_default();
        assert_eq!(letters(&blocks), 4 + 10 + 3 + 3);
        assert_eq!(at(0), Value::Null);
        let some = at(10);
        assert_eq!(some.as_array().unwrap().len(), 1);
        assert_eq!(some[0]["children"][1]["children"][0]["text"], "bold");
        assert_eq!(at(17).as_array().unwrap().len(), 2);
        assert_eq!(at(19)[2]["rows"].as_array().unwrap().len(), 1);
        assert_eq!(at(20), blocks);
        // Longer than a word, in any script.
        assert_eq!(start("día bueno", &mut 6), Some("día"));
    }
}
