//! A proposal is never written by the ordinary approval or profile editors.
//! Keep edits local to the request until the user explicitly chooses Create.
use crate::model::*;
use rune::TextEdit;
use serde_json::{Value, json};
use std::collections::HashMap;

/// What is open on somebody proposed: everything starts closed.
#[derive(Default)]
pub struct Open {
    pub name: bool,
    pub soul: bool,
    pub settings: bool,
    pub rest: bool,
    /// Not now: the note is being written.
    pub declining: bool,
    /// How wide the card is drawn, once it has been.
    pub width: f32,
}
pub struct Proposal {
    pub name: TextEdit,
    pub persona: TextEdit,
    pub fields: HashMap<String, TextEdit>,
    pub project: bool,
    pub open: Open,
    original: Value,
}
impl Proposal {
    pub fn new(v: &Value) -> Self {
        let fields = rows(&v["fields"])
            .iter()
            .filter(|f| f["editable"] == true)
            .map(|f| (field(f, "id").into(), TextEdit::new(typed(f))))
            .collect();
        Self {
            name: TextEdit::new(field(v, "name")),
            persona: TextEdit::new(field(v, "persona")),
            fields,
            project: v["project"].is_string() && v["place"] == "project",
            open: Open::default(),
            original: v.clone(),
        }
    }
    /// Their settings, as proposed.
    pub fn rows(&self) -> &[Value] {
        rows(&self.original["fields"])
    }
    pub fn payload(&self) -> Option<Value> {
        let name = self.name.text.trim();
        if name.is_empty() || (self.project && !self.original["project"].is_string()) {
            return None;
        }
        let mut data = json!({"decision":"approve","place":if self.project{"project"}else{"user"}});
        let mut edit = json!({});
        if name != field(&self.original, "name") {
            edit["name"] = json!(name)
        }
        if self.persona.text != field(&self.original, "persona") {
            edit["persona"] = if self.persona.text.is_empty() {
                Value::Null
            } else {
                json!(self.persona.text)
            }
        }
        let mut values = self.original["values"].clone();
        for f in rows(&self.original["fields"]) {
            let key = field(f, "id");
            if let Some(m) = self.fields.get(key)
                && f["editable"] == true
                && m.text != typed(f)
            {
                values[key] = if m.text.is_empty() {
                    Value::Null
                } else {
                    json!(written(f, &m.text))
                };
            }
        }
        if values != self.original["values"] {
            edit["values"] = values
        }
        if edit != json!({}) {
            data["profile"] = edit
        }
        Some(data)
    }
}

impl State {
    /// The thread a request came from.
    pub fn asked_in(&self, id: &str) -> String {
        self.approvals
            .iter()
            .find(|(_, all)| all.iter().any(|v| v["approvalId"] == id))
            .map_or_else(String::new, |(run, _)| run.clone())
    }
    pub fn create_profile(&mut self, id: &str) {
        let Some(draft) = self.proposals.get(id) else {
            return;
        };
        if !self.approvals.values().flatten().any(|v| {
            v["approvalId"] == id
                && v["status"] == "pending"
                && v["subject"]["proposal"] == draft.original
        }) {
            self.error = "This proposal has changed. Review it again.".into();
            return;
        }
        if let Some(body) = draft.payload() {
            self.post(
                Action::Decision(id.into()),
                format!("approvals/{}/decision", seg(id)),
                body,
            );
        }
    }
}
