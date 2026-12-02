use crate::{
    chat::ChatHub,
    config::{chat_presets, ChatOutput, ChatStyle, Config},
};
use axum::{
    extract::{Path, Query},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::sync::OnceLock;

// OBS can fail to load even a data: URL in a sandboxed frame with no system fallback.
// Send the bytes for the selected faces so the frame can register them before drawing.
fn frame_fonts(uses: impl Fn(&str) -> bool) -> String {
    use super::fonts_gen::FONTS;
    static EMBEDDED: OnceLock<Vec<OnceLock<String>>> = OnceLock::new();
    let embedded = EMBEDDED.get_or_init(|| FONTS.iter().map(|_| OnceLock::new()).collect());
    let faces = FONTS.iter().enumerate()
        .filter(|(_, font)| font.family == "Jost" || uses(font.family))
        .map(|(i, font)| {
            embedded[i]
                .get_or_init(|| {
                    json!({"family":font.family, "weight":font.weight, "style":font.style,
                        "data":STANDARD.encode(font.bytes)}).to_string()
                })
                .as_str()
        })
        .collect::<Vec<_>>();
    format!("[{}]", faces.join(","))
}

fn frame_page(fonts: &str, built_in: Option<&ChatStyle>) -> Response {
    let mut policy = String::from("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: https:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; ");
    let code = if let Some(style) = built_in {
        policy.push_str("frame-ancestors 'self'");
        // Only this server-selected, compiled program may run with the OBS page's origin.
        let json = serde_json::to_string(&style.code)
            .expect("serializable preset")
            .replace('<', "\\u003c");
        format!(r#"<script type="application/json" id="builtin-code">{json}</script>"#)
    } else {
        policy.push_str("sandbox allow-scripts");
        String::new()
    };
    let page = include_str!("../../overlay/chat/frame.html")
        .replace("/*__BASE__*/", include_str!("../../overlay/chat/frame.css"))
        .replace("/*__FRAME__*/", include_str!("../../overlay/chat/frame.js"))
        .replace("<!--__BUILTIN__-->", &code)
        .replace("/*__FONTS__*/", super::fonts_gen::FONT_FACE_CSS)
        .replace("/*__FONT_DATA__*/", fonts);
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "no-cache"),
            (header::CONTENT_SECURITY_POLICY, &policy),
        ],
        page,
    )
        .into_response()
}

#[derive(serde::Deserialize)]
pub(super) struct FontQuery {
    #[serde(default)]
    fonts: String,
}

pub(super) async fn frame(Query(q): Query<FontQuery>) -> Response {
    frame_page(
        &frame_fonts(|family| q.fonts.split(',').any(|f| f.eq_ignore_ascii_case(family))),
        None,
    )
}

pub(super) async fn preset_frame(Path(id): Path<String>) -> Response {
    let Some(style) = chat_presets().iter().find(|s| s.id == id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let css = style.code.css.to_ascii_lowercase();
    frame_page(
        &frame_fonts(|family| css.contains(&family.to_ascii_lowercase())),
        Some(style),
    )
}

fn public_layer(style: &ChatStyle, width: u32, height: u32) -> Value {
    let mut public = style.clone();
    for key in ["mutedLogins", "hideCommands", "events"] {
        public.settings.remove(key);
    }
    let builtin = chat_presets()
        .iter()
        .find(|s| s.id == style.id && s.code == style.code)
        .map(|s| &s.id);
    json!({"style":public,"width":width,"height":height,"builtin":builtin})
}

pub(super) type Layer = (ChatOutput, ChatStyle);
pub(super) fn resolve(cfg: &Config, id: &str) -> Option<Layer> {
    cfg.chat_overlay
        .resolve(id)
        .map(|(output, style)| (output.clone(), style.clone()))
}
pub(super) fn configure(output_id: &str, layer: Option<&Layer>, reader: &ChatHub) -> Value {
    match layer {
        Some((o, style)) => {
            let snapshot = reader.overlay_snapshot(output_id, style);
            json!({"command":"chatStyle","layer":public_layer(style,o.width,o.height),"snapshot":snapshot})
        }
        None => json!({"command":"chatStyle","layer":null}),
    }
}

/// Only the local panel creates these fixtures. They never enter ChatHub or the media queue.
#[derive(serde::Deserialize)]
pub struct ChatTest {
    style: ChatStyle,
    width: u32,
    height: u32,
    rows: Vec<Value>,
    assets: Value,
}

pub const TEST_SECONDS: u64 = 12;

pub fn test_message(test: Option<ChatTest>) -> Result<Value, String> {
    let Some(mut demo) = test else {
        return Ok(json!({"command": "chatTest", "layer": null}));
    };
    if !(1..=8192).contains(&demo.width) || !(1..=8192).contains(&demo.height) {
        return Err("Размеры оверлея должны быть от 1 до 8192 px.".into());
    }
    if demo.rows.is_empty() || demo.rows.len() > 20 {
        return Err("Выберите пример, в котором есть видимые реплики.".into());
    }
    let now = chrono::Utc::now().timestamp_millis();
    let delay = i64::from(demo.style.number("delay", 0).clamp(0, 3600)) * 1000;
    for (i, row) in demo.rows.iter_mut().enumerate() {
        if !row.is_object() || !row["fragments"].is_array() || !row["user"]["badges"].is_array() {
            return Err("Некорректная тестовая реплика.".into());
        }
        // Demonstrate arrivals immediately even when a moderation delay is configured.
        row["timestamp"] = (now - delay + i as i64 * 750).into();
    }
    Ok(json!({
        "command": "chatTest", "durationMs": TEST_SECONDS * 1000,
        "layer": public_layer(&demo.style, demo.width, demo.height),
        "snapshot": {"rows": demo.rows, "now": now, "generation": 0, "moderation": 0},
        "assets": demo.assets
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn obs_test_is_finite_and_uses_the_draft_without_private_settings() {
        let mut style = chat_presets()[0].clone();
        style
            .settings
            .insert("delay".into(), crate::config::StyleValue::Number(12));
        let row = json!({"user":{"badges":[]},"fragments":[{"type":"text","text":"Привет"}]});
        let demo = || ChatTest {
            style: style.clone(),
            width: 320,
            height: 800,
            rows: vec![row.clone(), row.clone()],
            assets: json!({}),
        };
        let out = test_message(Some(demo())).unwrap();
        assert_eq!(out["durationMs"], 12000);
        assert_eq!(out["layer"]["builtin"], style.id);
        assert_eq!(out["layer"]["height"], 800);
        assert!(out["layer"]["style"]["settings"]
            .get("mutedLogins")
            .is_none());
        let now = out["snapshot"]["now"].as_i64().unwrap();
        assert_eq!(out["snapshot"]["rows"][0]["timestamp"], now - 12000);
        assert_eq!(out["snapshot"]["rows"][1]["timestamp"], now - 11250);
        let mut draft = demo();
        draft.style.code.css.push_str("#chat{color:white}");
        assert!(test_message(Some(draft)).unwrap()["layer"]["builtin"].is_null());
        assert!(test_message(Some(ChatTest { width: 0, ..demo() })).is_err());
        assert!(test_message(Some(ChatTest {
            rows: vec![],
            ..demo()
        }))
        .is_err());
        assert_eq!(
            test_message(None).unwrap(),
            json!({"command":"chatTest","layer":null})
        );
    }
}
