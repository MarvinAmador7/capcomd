//! Resolve the model shown in a composer and the values a run will actually use.
use crate::model::*;
use serde_json::Value;

pub type Draft = (String, String);
pub struct Menu {
    pub draft: Option<Draft>,
    pub cursor: String,
    /// Words that narrow the list, and what they were when `cursor` was set: new ones start again
    /// at the best match.
    pub query: rune::TextEdit,
    pub searched: String,
}

pub fn available_at<'a>(driver: &'a Value, sandbox: &str) -> &'a Value {
    let here = &driver["sandboxes"][sandbox];
    if here["available"].is_boolean() {
        here
    } else {
        driver
    }
}

pub fn model_name<'a>(driver: &'a Value, model: &'a str) -> &'a str {
    if model.is_empty() {
        return title(driver);
    }
    let entry = find(rows(&driver["models"]), model);
    if entry.is_null() { model } else { title(entry) }
}

impl State {
    pub fn sandbox(&self) -> &str {
        if !self.prefs.sandbox.is_empty() {
            return &self.prefs.sandbox;
        }
        rows(&self.options["sandboxes"])
            .iter()
            .find(|v| v["default"] == true)
            .map_or("host", |v| field(v, "name"))
    }
    pub fn planner(&self) -> &Value {
        let drivers = rows(&self.options["drivers"]);
        drivers
            .iter()
            .min_by_key(|d| {
                (
                    available_at(d, self.sandbox())["available"] == false,
                    d["provider"] != self.prefs.driver,
                    d["default"] != true,
                )
            })
            .unwrap_or(&Value::Null)
    }
    pub fn saved_effort<'a>(&'a self, driver: &Value) -> &'a str {
        let id = field(driver, "provider");
        let saved = self
            .prefs
            .efforts
            .get(id)
            .map(String::as_str)
            .unwrap_or_else(|| {
                if id == self.prefs.driver {
                    &self.prefs.effort
                } else {
                    ""
                }
            });
        if rows(&driver["efforts"]).iter().any(|e| e == saved) {
            saved
        } else {
            ""
        }
    }
    pub fn planner_params(&self) -> (&str, &str, &str) {
        let d = self.planner();
        if d.is_null() {
            return (&self.prefs.driver, &self.prefs.model, &self.prefs.effort);
        }
        let id = field(d, "provider");
        let model = &self.prefs.model;
        let chosen = if id == self.prefs.driver && !find(rows(&d["models"]), model).is_null() {
            model.as_str()
        } else {
            ""
        };
        let effort = self.saved_effort(d);
        // Leave project defaults to the daemon when there is no override.
        if self.prefs.driver.is_empty() && effort.is_empty() && d["default"] == true {
            ("", "", "")
        } else {
            (id, chosen, effort)
        }
    }
    pub fn pick_model(&mut self, provider: &str, id: &str) {
        let Some(d) = rows(&self.options["drivers"])
            .iter()
            .find(|d| d["provider"] == provider)
        else {
            return;
        };
        if available_at(d, self.sandbox())["available"] == false {
            return;
        }
        let effort = self.saved_effort(d).to_owned();
        if !self.prefs.driver.is_empty() {
            self.prefs
                .efforts
                .insert(self.prefs.driver.clone(), self.prefs.effort.clone());
        }
        self.prefs.driver = provider.to_owned();
        self.prefs.model = id.to_owned();
        self.prefs.effort = effort;
        self.profile.clear();
        self.save();
    }
    pub fn pick_effort(&mut self, provider: &str, effort: &str) {
        if self.prefs.driver != provider {
            self.pick_model(provider, "");
        }
        self.prefs
            .efforts
            .insert(provider.to_owned(), effort.to_owned());
        self.prefs.effort = effort.to_owned();
        self.profile.clear();
        self.save()
    }
}
