//! What the person can choose. Kept as loose JSON, so a setting that this version does not know survives.

use serde_json::{Map, Value, json};

#[derive(Clone, Debug, PartialEq)]
pub struct Settings(pub Map<String, Value>);

impl Default for Settings {
    fn default() -> Self {
        let all = json!({
            "prefer": "plan", "mode": "auto", "priority": "best", "pins": {}, "off": [], "describe": true, "check": false,
            "sound": true, "speak": false, "look": "dark", "autoRank": true, "saveTo": "",
        });
        match all {
            Value::Object(m) => Settings(m),
            _ => unreachable!(),
        }
    }
}

impl Settings {
    /// The saved settings on top of the normal ones.
    pub fn load(saved: Option<Map<String, Value>>) -> Self {
        let mut s = Settings::default();
        s.0.extend(saved.unwrap_or_default());
        if !matches!(s.text("look"), "dark" | "contrast") {
            s.0.insert("look".into(), "dark".into());
        }
        s
    }
    /// Takes over the settings that exist and ignores the rest.
    pub fn change(&mut self, patch: Map<String, Value>) {
        let known = Settings::default().0;
        self.0.extend(patch.into_iter().filter(|(k, _)| known.contains_key(k)));
    }
    pub fn text(&self, name: &str) -> &str {
        self.0.get(name).and_then(Value::as_str).unwrap_or_default()
    }
    pub fn is_on(&self, name: &str) -> bool {
        self.0.get(name).is_some_and(crate::js::truthy)
    }
    /// Has the person switched this connection off?
    pub fn is_off(&self, connection: &str) -> bool {
        self.0.get("off").and_then(Value::as_array).is_some_and(|a| a.iter().any(|v| v == connection))
    }
}
