//! Public projection for an OBS source. Reader state and moderation controls stay local.
use super::{ChatEntry, ChatHub};
use crate::config::{ChatOverlayConfig, ChatStyle, StyleValue};
use crate::twitch::helix::BadgeSet;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tokio::sync::watch;

pub(super) struct PresetReplay {
    style_id: String,
    started_at: i64,
    ids: HashSet<String>,
}

struct OverlayRules {
    delay: i64,
    ttl: i64,
    max_rows: usize,
    muted: HashSet<String>,
    hide_commands: bool,
    events: bool,
}

impl OverlayRules {
    fn new(style: &ChatStyle) -> Self {
        let muted = match style.settings.get("mutedLogins") {
            Some(StyleValue::Text(s)) => s
                .split(|c: char| c == ',' || c.is_whitespace())
                .map(|s| s.trim_start_matches('@').to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect(),
            _ => HashSet::new(),
        };
        Self {
            delay: i64::from(style.number("delay", 0).clamp(0, 3600)) * 1000,
            ttl: i64::from(style.number("ttl", 0).clamp(0, 86400)) * 1000,
            max_rows: style.number("maxRows", 12).clamp(1, 100) as usize,
            hide_commands: style.flag("hideCommands", false),
            events: style.flag("events", true),
            muted,
        }
    }

    fn visible(&self, e: &ChatEntry) -> bool {
        !e.deleted && !e.overlay_removed && (self.events || e.event.is_empty())
            && !(self.hide_commands && e.text.trim_start().starts_with('!'))
            && !self.muted.contains(&e.login.to_ascii_lowercase())
    }
}

impl ChatHub {
    pub fn subscribe_overlay(&self) -> watch::Receiver<()> {
        self.overlay_changes.subscribe()
    }

    pub fn set_badges(&self, channel: &str, badges: Vec<BadgeSet>) {
        let mut h = self.state.lock();
        if h.channel_id != channel {
            return;
        }
        h.badge_images.clear();
        for set in badges {
            let versions = h.badge_images.entry(set.set_id).or_default();
            versions.extend(
                set.versions
                    .into_iter()
                    .map(|b| (b.id, (b.image_url_2x, b.title))),
            );
        }
        self.overlay_changes.send_replace(());
    }

    /// Start a fresh display interval for the last eligible messages when a style is selected.
    /// The selection belongs to the output, so every OBS connection uses the same deadline.
    pub fn update_overlay_outputs(&self, before: &ChatOverlayConfig, after: &ChatOverlayConfig) {
        let now = chrono::Utc::now().timestamp_millis();
        let mut h = self.state.lock();
        h.overlay_replays.retain(|id, replay| {
            after.outputs.get(id).is_some_and(|o| o.style_id == replay.style_id)
        });
        for (id, output) in &after.outputs {
            if before.outputs.get(id).is_some_and(|old| old.style_id == output.style_id) {
                continue;
            }
            let Some((_, style)) = after.resolve(id) else { continue };
            let rules = OverlayRules::new(style);
            if rules.ttl == 0 { continue; }
            let ids = h.entries.iter().rev()
                .filter(|e| e.timestamp + rules.delay <= now && rules.visible(e))
                .take(rules.max_rows)
                .map(|e| e.id.clone())
                .collect();
            h.overlay_replays.insert(id.clone(), PresetReplay { style_id: style.id.clone(), started_at: now, ids });
        }
    }

    pub fn overlay_snapshot(&self, output_id: &str, style: &ChatStyle) -> Value {
        let h = self.state.lock();
        let now = chrono::Utc::now().timestamp_millis();
        let rules = OverlayRules::new(style);
        let replay = h.overlay_replays.get(output_id)
            .filter(|r| r.style_id == style.id && rules.ttl > 0 && r.started_at + rules.ttl > now);
        let parents: HashMap<_, _> = h
            .entries
            .iter()
            .filter(|e| !e.message_id.is_empty())
            .map(|e| (e.message_id.as_str(), e))
            .collect();
        let mut visible_count = 0;
        let mut rows = Vec::new();
        for e in h.entries.iter().rev().filter(|e| rules.visible(e)) {
            let appears = e.timestamp + rules.delay;
            let replay_until = replay.filter(|r| r.ids.contains(&e.id))
                .map(|r| r.started_at.max(appears) + rules.ttl);
            if appears <= now {
                if visible_count >= rules.max_rows { break; }
                if rules.ttl > 0 && replay_until.unwrap_or(appears + rules.ttl) <= now { continue; }
                visible_count += 1;
            }
            let reply = e.reply.as_ref().filter(|r| !r.deleted && match parents.get(r.message_id.as_str()) {
                Some(parent) => rules.visible(parent),
                None => !rules.muted.contains(&r.login.to_ascii_lowercase()) && !rules.muted.contains(&r.name.to_ascii_lowercase()) && !(rules.hide_commands && r.text.trim_start().starts_with('!')),
            }).map(|r| json!({"parentId":format!("chat:{}", r.message_id), "userId":r.user_id,"name":r.name,"text":r.text.chars().take(100).collect::<String>()}));
            let mut fragments: Vec<_> = e.fragments.iter().map(|f| {
                if let Some(url) = &f.gif_url { json!({"type":"gif","text":f.text,"asset":{"image":url}}) }
                else if let Some(url) = &f.image_url { json!({"type":"emote","text":f.text,"asset":{"image":url,"still":url.replace("/animated/", "/static/")}}) }
                else if let Some(id) = &f.user_id { json!({"type":"mention","text":f.text,"userId":id,"toHost":id == &h.channel_id}) }
                else { json!({"type":"text","text":f.text}) }
            }).collect();
            if !e.text.is_empty() && fragments.iter().all(|f| f.get("asset").is_none() && f["text"].as_str().unwrap_or("").trim().is_empty()) {
                fragments.clear();
                fragments.push(json!({"type":"text","text":e.text}));
            }
            let badges: Vec<_> = e
                .badges
                .iter()
                .filter_map(|b| h.badge_images.get(&b.set_id)?.get(&b.id))
                .map(|(url, title)| json!({"label":title,"asset":{"image":url}}))
                .collect();
            let to_host = fragments.iter().any(|f| f["toHost"] == true)
                || reply.as_ref().is_some_and(|r| r["userId"] == h.channel_id);
            let mut row = json!({"id":e.id,"timestamp":e.timestamp,"kind":e.overlay_kind,"label":e.event,"user":{"id":e.user_id,"login":e.login,"name":e.name,"color":e.color,"badges":badges},"reply":reply,"fragments":fragments,"toHost":to_host});
            if let Some(until) = replay_until {
                row["visibleUntil"] = until.into();
            }
            rows.push(row);
        }
        rows.reverse();
        json!({"rows":rows,"generation":h.generation,"moderation":h.moderation,"now":now})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{chat_presets, ChatOutput};

    #[test]
    fn replay_keeps_only_the_selected_outputs_eligible_rows() {
        let reader = ChatHub::default();
        reader.set_channel("host");
        let now = chrono::Utc::now();
        for (index, login) in ["other", "viewer", "bot", "pending"].into_iter().enumerate() {
            let age = if login == "pending" { 0 } else { 3600 - index as i64 };
            let timestamp = (now - chrono::Duration::seconds(age)).to_rfc3339();
            reader.ingest("host", "channel.chat.message", login, &timestamp, &json!({
                "message_id": login, "chatter_user_login": login, "message": {"text": "реплика"}
            }));
        }
        let mut style = chat_presets().iter().find(|s| s.id == "lower-third").unwrap().clone();
        style.id = "user_timed".into();
        style.settings.insert("delay".into(), StyleValue::Number(30));
        style.settings.insert("mutedLogins".into(), StyleValue::Text("bot".into()));
        let mut config = ChatOverlayConfig::default();
        config.styles.push(style.clone());
        config.outputs.insert("main".into(), ChatOutput { style_id: style.id.clone(), ..Default::default() });
        reader.update_overlay_outputs(&ChatOverlayConfig::default(), &config);

        let snapshot = |output| reader.overlay_snapshot(output, &style)["rows"].clone();
        let rows = snapshot("main");
        assert_eq!(rows.as_array().unwrap().len(), 2);
        assert_eq!(rows[0]["id"], "chat:viewer");
        assert!(rows[0]["visibleUntil"].is_number());
        assert_eq!(rows[1]["id"], "chat:pending");
        assert!(rows[1].get("visibleUntil").is_none());
        assert_eq!(snapshot("another"), json!([rows[1]]));
        let before = config.clone();
        config.outputs.get_mut("main").unwrap().width += 1;
        reader.update_overlay_outputs(&before, &config);
        assert_eq!(snapshot("main"), rows);
        reader.delete("viewer");
        assert_eq!(snapshot("main"), json!([rows[1]]));
    }

    #[test]
    fn a_badged_message_keeps_its_plain_text_when_fragments_are_empty() {
        use crate::twitch::helix::{BadgeImage, BadgeSet};
        let reader = ChatHub::default();
        reader.set_channel("host");
        reader.set_badges("host", vec![BadgeSet { set_id: "vip".into(), versions: vec![
            BadgeImage { id: "1".into(), title: "VIP".into(), image_url_2x: "badge.png".into() }
        ] }]);
        reader.ingest("host", "channel.chat.message", "evt", "", &json!({
            "message_id":"line","chatter_user_login":"lisa","chatter_user_name":"Лиса",
            "badges":[{"set_id":"vip","id":"1"}],
            "message":{"text":"Вижу огни у реки!","fragments":[{"type":"text","text":""}]}
        }));
        let row = &reader.overlay_snapshot("chat", &chat_presets()[0])["rows"][0];
        assert_eq!(row["user"]["badges"][0]["label"], "VIP");
        assert_eq!(row["user"]["name"], "Лиса");
        assert_eq!(row["fragments"], json!([{"type":"text","text":"Вижу огни у реки!"}]));
    }

    #[test]
    fn projection_filters_before_limiting_and_does_not_publish_reader_actions() {
        let hub = ChatHub::default();
        hub.set_channel("streamer");
        let mut activity = hub.subscribe_overlay();
        let mut style = chat_presets()[0].clone();
        style
            .settings
            .insert("maxRows".into(), StyleValue::Number(1));
        style
            .settings
            .insert("mutedLogins".into(), StyleValue::Text("@BOT".into()));
        let mut message = json!({"message_id":"first","chatter_user_login":"bot","chatter_user_id":"b","message":{"text":"hidden"}});
        hub.ingest("streamer", "channel.chat.message", "first", "", &message);
        message = json!({"message_id":"second","chatter_user_login":"viewer","chatter_user_id":"v","message":{"text":"@s GIF","fragments":[
            {"type":"mention","text":"@s","mention":{"user_id":"streamer"}},{"type":"gif","text":"GIF","gif":{"url":"https://static-cdn.jtvnw.net/example.gif?size=original"}}]},
            "reply":{"parent_message_id":"first","parent_user_id":"b","parent_message_body":"hidden"}});
        hub.ingest("streamer", "channel.chat.message", "second", "", &message);
        hub.ingest(
            "streamer",
            "channel.follow",
            "follow",
            "",
            &json!({"user_login":"bot"}),
        );
        let snap = hub.overlay_snapshot("chat", &style);
        let row = &snap["rows"][0];
        assert_eq!(row["id"], "chat:second");
        assert_eq!(row["kind"], "message");
        assert_eq!(row["toHost"], true);
        assert_eq!(
            row["fragments"][1]["asset"]["image"],
            "https://static-cdn.jtvnw.net/example.gif?size=original"
        );
        assert!(row["reply"].is_null());
        for private in ["read", "sentByBot", "deleted"] {
            assert!(row.get(private).is_none());
        }
        activity.borrow_and_update();
        hub.mark(hub.snapshot().generation, &["chat:second".into()], true);
        hub.note_sent("second");
        assert!(!activity.has_changed().unwrap());
        hub.delete("second");
        assert!(activity.has_changed().unwrap());
        let cleared = hub.overlay_snapshot("chat", &style);
        assert_ne!(snap["moderation"], cleared["moderation"]);
        assert_eq!(cleared["rows"], json!([]));
    }
    #[test]
    fn chat_clear_also_removes_twitch_events_without_a_message_id() {
        let hub = ChatHub::default();
        hub.set_channel("streamer");
        let style = &chat_presets()[0];
        let follow = json!({"user_id":"viewer","user_login":"viewer"});
        hub.ingest(
            "streamer",
            "channel.follow",
            "follow",
            "2026-01-01T10:00:00Z",
            &follow,
        );
        assert_eq!(hub.overlay_snapshot("chat", style)["rows"][0]["kind"], "follow");
        hub.ingest(
            "streamer",
            "channel.chat.clear",
            "clear",
            "2026-01-01T10:01:00Z",
            &json!({}),
        );
        hub.ingest(
            "streamer",
            "channel.follow",
            "late",
            "2026-01-01T09:59:00Z",
            &follow,
        );
        assert_eq!(hub.overlay_snapshot("chat", style)["rows"], json!([]));
        hub.ingest(
            "streamer",
            "channel.follow",
            "new",
            "2026-01-01T10:02:00Z",
            &follow,
        );
        assert_eq!(hub.overlay_snapshot("chat", style)["rows"][0]["id"], "event:new");
    }
}
