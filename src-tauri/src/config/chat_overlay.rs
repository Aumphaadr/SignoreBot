//! Built-in styles are compiled into the application. Only user styles and routing live in config.
use super::Overlay;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, TS)]
#[serde(untagged)]
#[ts(export, export_to = "config.ts")]
pub enum StyleValue {
    Flag(bool),
    Number(i32),
    Text(String),
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, export_to = "config.ts")]
pub struct StyleCode {
    pub frame: String,
    pub html: String,
    pub css: String,
    pub js: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, export_to = "config.ts")]
pub struct StyleControl {
    pub key: String,
    pub label: String,
    pub choices: BTreeMap<String, String>,
    pub min: Option<i32>,
    pub max: Option<i32>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, export_to = "config.ts")]
pub struct ChatStyle {
    pub id: String,
    pub name: String,
    pub description: String,
    pub code: StyleCode,
    pub settings: BTreeMap<String, StyleValue>,
    pub controls: Vec<StyleControl>,
}
impl ChatStyle {
    pub fn number(&self, key: &str, fallback: i32) -> i32 {
        match self.settings.get(key) {
            Some(StyleValue::Number(n)) => *n,
            _ => fallback,
        }
    }
    pub fn flag(&self, key: &str, fallback: bool) -> bool {
        match self.settings.get(key) {
            Some(StyleValue::Flag(b)) => *b,
            _ => fallback,
        }
    }
}

pub fn chat_presets() -> &'static [ChatStyle] {
    static PRESETS: OnceLock<Vec<ChatStyle>> = OnceLock::new();
    PRESETS.get_or_init(|| {
        serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/chat-presets.json")))
            .expect("built-in chat presets")
    })
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, export_to = "config.ts")]
pub struct ChatOutput {
    pub style_id: String,
    pub width: u32,
    pub height: u32,
}
impl Default for ChatOutput {
    fn default() -> Self {
        Self {
            style_id: String::new(),
            width: 480,
            height: 288,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, export_to = "config.ts")]
pub struct ChatOverlayConfig {
    pub styles: Vec<ChatStyle>,
    pub outputs: BTreeMap<String, ChatOutput>,
}

impl ChatOverlayConfig {
    pub fn resolve(&self, overlay_id: &str) -> Option<(&ChatOutput, &ChatStyle)> {
        let output = self.outputs.get(overlay_id)?;
        let style = chat_presets()
            .iter()
            .chain(&self.styles)
            .find(|s| s.id == output.style_id)?;
        Some((output, style))
    }
    pub fn normalize(&mut self, overlays: &[Overlay]) {
        let mut ids = HashSet::new();
        self.styles.retain(|s| {
            s.id.starts_with("user_") && !s.name.trim().is_empty() && ids.insert(s.id.clone())
        });
        ids.extend(chat_presets().iter().map(|s| s.id.clone()));
        self.outputs.retain(|id, output| {
            output.width = output.width.clamp(1, 8192);
            output.height = output.height.clamp(1, 8192);
            overlays.iter().any(|o| &o.id == id) && ids.contains(&output.style_id)
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{store, Config};

    #[test]
    fn only_user_styles_and_valid_assignments_survive_a_round_trip() {
        let mut cfg: Config = serde_json::from_str("{}").unwrap();
        assert!(cfg.chat_overlay.outputs.is_empty());
        let original = chat_presets().iter().find(|s| s.id == "camp").unwrap();
        assert_eq!(chat_presets().len(), 15);
        let mut copy = original.clone();
        copy.id = "user_camp".into();
        copy.name = "Мой чат".into();
        copy.code.js = "/* мой JS */".into();
        cfg.overlays.push(Overlay {
            id: "stream".into(),
            ..Default::default()
        });
        cfg.chat_overlay.styles = vec![original.clone(), copy.clone(), copy.clone()];
        let output = ChatOutput {
            style_id: copy.id.clone(),
            width: 320,
            height: 800,
        };
        cfg.chat_overlay
            .outputs
            .insert("stream".into(), output.clone());
        cfg.chat_overlay
            .outputs
            .insert("удалённый".into(), output.clone());
        cfg.normalize();
        let exported = store::export_document(&cfg);
        let (mut saved, _) = store::parse_document(&exported.to_string()).unwrap();
        assert_eq!(saved.chat_overlay.styles, vec![copy.clone()]);
        assert_eq!(saved.chat_overlay.outputs.len(), 1);
        assert_eq!(saved.chat_overlay.resolve("stream"), Some((&output, &copy)));
        assert_ne!(original.code.js, copy.code.js);
        saved.chat_overlay.styles.clear();
        saved.normalize();
        assert!(saved.chat_overlay.outputs.is_empty());
    }
}
