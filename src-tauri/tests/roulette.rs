//! Реальный движок и протокол оверлея. Без аккаунта, сети и случайных задержек.
use serde_json::Value;
use signorebot_lib::config::*;
use signorebot_lib::engine::{Engine, RewardSource};
use signorebot_lib::media::{referenced_files, replace_references};
use signorebot_lib::overlay::hub::OverlayHub;
use signorebot_lib::paths::AppPaths;
use signorebot_lib::secrets::Secrets;
use signorebot_lib::twitch::eventsub::parse_notifications;
use signorebot_lib::twitch::{accounts::AuthManager, helix::Helix};
use std::sync::Arc;
use tokio::sync::mpsc::Receiver;
use tokio::time::{timeout, Duration};

fn roll() -> Roulette {
    Roulette {
        id: "r".into(),
        overlay_id: "one".into(),
        cell_font: "Comfortaa".into(),
        result_font: "Lobster".into(),
        direction: RouletteDirection::Left,
        tilt: -27,
        cells: ["a", "b"]
            .into_iter()
            .map(|text| RouletteCell {
                id: text.into(),
                text: text.into(),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    }
}
fn config() -> Config {
    let mut cfg = Config::default();
    for path in ["one", "two"] {
        cfg.overlays.push(Overlay {
            id: path.into(),
            name: path.into(),
            path: path.into(),
            fallback: None,
            fallback_enabled: false,
        });
    }
    cfg.roulettes.push(roll());
    cfg.rewards.push(Reward {
        reward_id: "rw".into(),
        reward_title: "Задание".into(),
        roulette_id: "r".into(),
        ..Default::default()
    });
    cfg.normalize();
    cfg
}
fn engine(dir: &tempfile::TempDir) -> Arc<Engine> {
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(auth.clone()));
    Engine::new(
        Arc::new(parking_lot::RwLock::new(config())),
        auth,
        helix,
        OverlayHub::new(),
        paths.deleted_messages_log(),
    )
}
async fn packet(rx: &mut Receiver<String>, command: &str) -> Value {
    let msg = timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    let v: Value = serde_json::from_str(&msg).unwrap();
    assert_eq!(v["command"], command);
    v
}
async fn prepare(rx: &mut Receiver<String>) -> String {
    let v = packet(rx, "roulettePrepare").await;
    assert_eq!(v["roulette"]["tilt"], -27);
    assert_eq!(v["roulette"]["direction"], "left");
    assert_eq!(v["roulette"]["cellFont"], "Comfortaa");
    assert_eq!(v["roulette"]["resultFont"], "Lobster");
    v["id"].as_str().unwrap().to_owned()
}
fn finish(e: &Engine, client: u64, id: &str) {
    e.hub.spin_ack(client, id, "shown");
    e.hub.spin_ack(client, id, "finished");
}

#[test]
fn roulette_transitions_keep_the_full_spin_and_hold() {
    let mut r: Roulette = serde_json::from_str(r#"{"duration":4,"hold":3,"delay":7}"#).unwrap();
    r.normalize();
    assert_eq!(r.animation, MediaAnimation::default());
    assert_eq!(r.playback_ms(), 7000);
    r.animation = MediaAnimation {
        enter: "fadeInTop".into(),
        exit: "fadeOutRight".into(),
        enter_duration: 0.7,
        exit_duration: 1.4,
    };
    r.normalize();
    assert_eq!(r.playback_ms(), 9100);
    let saved = serde_json::to_value(&r).unwrap();
    assert!(saved["animation"]["enterDuration"].is_number());
    assert_eq!(
        serde_json::from_value::<Roulette>(saved).unwrap().animation,
        r.animation
    );
    r.animation.enter_duration = -1.0;
    r.animation.exit_duration = 5.0;
    r.animation.exit = "fadeIn".into();
    r.normalize();
    assert_eq!(r.animation.exit, "none");
    assert_eq!(r.animation.exit_duration, 2.0);
    assert_eq!(r.playback_ms(), 7100);
    r.animation.enter = "unknown".into();
    r.normalize();
    assert_eq!(r.playback_ms(), 7000);
}

#[test]
fn config_compatibility_and_media() {
    let mut old: Config = serde_json::from_str(r#"{"rewards":[{"rewardId":"rw"}]}"#).unwrap();
    old.normalize();
    assert!(old.roulettes.is_empty() && old.rewards[0].roulette_id.is_empty());
    let mut cfg = config();
    let r = &mut cfg.roulettes[0];
    r.tilt = 75;
    r.cells[0].weight = 0;
    r.cells[1].weight = u32::MAX;
    r.common = "media:cat.png".into();
    r.cells[0].art = r.common.clone();
    r.pin = "media:pin.png".into();
    r.background.effect = "media:roll.wav".into();
    r.finish.effect = "media:ding.wav".into();
    r.tick.effect = "media:tick.ogg".into();
    r.cell_font = "media:Надпись.ttf".into();
    r.result_font = "media:result.woff2".into();
    assert_eq!(replace_references(&mut cfg, "cat.png", "kitty.png"), 2);
    assert_eq!(replace_references(&mut cfg, "Надпись.ttf", "cell.ttf"), 1);
    assert_eq!(replace_references(&mut cfg, "result.woff2", "win.woff2"), 1);
    let used = referenced_files(&cfg);
    for f in [
        "kitty.png",
        "pin.png",
        "roll.wav",
        "ding.wav",
        "tick.ogg",
        "cell.ttf",
        "win.woff2",
    ] {
        assert!(used.contains(f));
    }
    assert!(!used.contains("cat.png"));
    cfg.rewards.push(Reward {
        reward_id: "other".into(),
        roulette_id: "r".into(),
        roulette_confirm: true,
        ..Default::default()
    });
    cfg.normalize();
    let r = &cfg.roulettes[0];
    assert_eq!(
        (r.tilt, r.cells[0].weight, r.cells[1].weight),
        (35, 1, 10000)
    );
    assert_eq!(cfg.rewards[0].roulette_id, "r");
    assert!(cfg.rewards[1].roulette_id.is_empty() && !cfg.rewards[1].roulette_confirm);
    cfg.roulettes.clear();
    cfg.normalize();
    assert!(cfg.rewards[0].roulette_id.is_empty());
}

#[tokio::test]
async fn history_preserves_renamed_media_for_replay_after_restart() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    let (a, mut main) = e.hub.connect("one", "obs".into());
    let mut r = roll();
    r.common = "media:old.png".into();
    r.cell_font = "media:old.ttf".into();
    r.result_font = r.cell_font.clone();
    e.roulette.launch(r, false).unwrap();
    let prep = packet(&mut main, "roulettePrepare").await;
    let id = prep["id"].as_str().unwrap();
    assert!(e.roulette.uses("old.ttf"));
    e.hub.spin_ack(a, id, "ready");
    let start = packet(&mut main, "rouletteStart").await;
    finish(&e, a, id);
    packet(&mut main, "rouletteStop").await;

    assert!(!e.roulette.uses("old.ttf"));
    assert!(e.roulette.referenced_media().contains("old.ttf"));
    e.roulette.rename_history_media("old.ttf", "new.ttf");
    e.roulette.rename_history_media("old.png", "new.png");
    let restarted = engine(&dir);
    let files = restarted.roulette.referenced_media();
    assert!(files.contains("new.ttf") && files.contains("new.png"));
    assert!(!files.contains("old.ttf") && !files.contains("old.png"));
    let entry = &restarted.roulette.status().history[0];
    assert_eq!(entry.roulette.cell_font, "media:new.ttf");
    assert_eq!(entry.roulette.result_font, "media:new.ttf");
    assert_eq!(entry.roulette.common, "media:new.png");
    assert_eq!(entry.winner.as_deref(), start["winner"].as_str());
}

#[tokio::test]
async fn mirrors_reconnect_and_repeat_the_recorded_winner() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    assert!(e.roulette.launch(roll(), false).is_err());
    let (a, mut main) = e.hub.connect("one", "obs".into());
    let (b, mut mirror) = e.hub.connect("one", "monitor".into());
    let (stranger, mut other) = e.hub.connect("two", "another".into());
    e.roulette.launch(roll(), false).unwrap();
    let id = prepare(&mut main).await;
    assert_eq!(prepare(&mut mirror).await, id);
    e.hub.spin_ack(stranger, &id, "ready");
    e.hub.spin_ack(a, &id, "ready");
    let start = packet(&mut main, "rouletteStart").await;
    assert_eq!(start["sound"], true);
    assert!(e.roulette.status().history.is_empty());
    e.hub.spin_ack(b, &id, "ready");
    let copy = packet(&mut mirror, "rouletteStart").await;
    assert_eq!(start["winner"], copy["winner"]);
    assert_eq!(copy["sound"], false);
    assert!(other.try_recv().is_err());
    e.hub.disconnect(a);
    e.hub.disconnect(b);
    let (c, mut later) = e.hub.connect("one", "new".into());
    assert_eq!(prepare(&mut later).await, id);
    e.hub.spin_ack(c, &id, "ready");
    let restored = packet(&mut later, "rouletteStart").await;
    assert_eq!(restored["winner"], start["winner"]);
    assert!(restored["elapsedMs"].as_u64() >= start["elapsedMs"].as_u64());
    finish(&e, c, &id);
    packet(&mut later, "rouletteStop").await;
    let restarted = engine(&dir);
    let status = restarted.roulette.status();
    assert_eq!(status.history[0].phase, "shown");
    assert_eq!(
        status.history[0].winner.as_deref(),
        start["winner"].as_str()
    );
    restarted.config.write().roulettes[0].cells.clear();
    let (c, mut later) = restarted.hub.connect("one", "replay".into());
    restarted.roulette.replay(&id).unwrap();
    let replay = prepare(&mut later).await;
    assert_ne!(id, replay);
    assert!(restarted.roulette.status().queue[0].winner.is_none());
    restarted.hub.spin_ack(c, &replay, "ready");
    assert_eq!(
        packet(&mut later, "rouletteStart").await["winner"],
        start["winner"]
    );
    finish(&restarted, c, &replay);
    packet(&mut later, "rouletteStop").await;
    assert_eq!(restarted.roulette.status().history.len(), 1);
}

#[tokio::test]
async fn promoted_mirror_keeps_its_confirmation_if_primary_disconnects() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    let (a, mut primary) = e.hub.connect("one", "obs".into());
    let (b, mut mirror) = e.hub.connect("one", "mirror".into());
    e.roulette.launch(roll(), false).unwrap();
    let id = prepare(&mut primary).await;
    assert_eq!(prepare(&mut mirror).await, id);
    e.hub.spin_ack(a, &id, "ready");
    let winner = packet(&mut primary, "rouletteStart").await["winner"].clone();
    e.hub.spin_ack(b, &id, "ready");
    assert_eq!(packet(&mut mirror, "rouletteStart").await["winner"], winner);

    // У зеркала кадр остановки успел отрисоваться раньше, чем у основного OBS.
    e.hub.spin_ack(b, &id, "shown");
    e.hub.disconnect(a);
    e.hub.spin_ack(b, &id, "finished");
    packet(&mut mirror, "rouletteStop").await;
    let status = e.roulette.status();
    assert!(status.queue.is_empty());
    assert_eq!(status.history.len(), 1);
    assert_eq!(status.history[0].phase, "shown");
    assert_eq!(status.history[0].winner.as_deref(), winner.as_str());
}

#[tokio::test]
async fn queues_are_bounded_and_independent() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    let (_, mut one) = e.hub.connect("one", "one".into());
    let (b, mut two) = e.hub.connect("two", "two".into());
    let mut r = roll();
    r.pin = "media:pin.png".into();
    for _ in 0..6 {
        e.roulette.launch(r.clone(), true).unwrap();
    }
    assert!(e.roulette.launch(r.clone(), true).is_err());
    assert!(e.roulette.uses("pin.png"));
    r.overlay_id = "two".into();
    e.roulette.launch(r, true).unwrap();
    prepare(&mut one).await;
    let id = prepare(&mut two).await;
    e.roulette.clear(Some("one"), false);
    assert_eq!(e.roulette.status().queue.len(), 2);
    e.roulette.clear(Some("one"), true);
    packet(&mut one, "rouletteStop").await;
    e.hub.spin_ack(b, &id, "ready");
    packet(&mut two, "rouletteStart").await;
    finish(&e, b, &id);
    packet(&mut two, "rouletteStop").await;
    assert!(!e.roulette.uses("pin.png"));
    assert!(e.roulette.status().history.is_empty());
}

#[tokio::test]
async fn twitch_ids_only_once_with_or_without_viewer_text() {
    use RewardSource::{Chat, EventSub};
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    let (a, mut main) = e.hub.connect("one", "obs".into());
    e.handle_reward("rw", "Alice", "hello", Chat, Some("msg1"))
        .await;
    assert!(e.roulette.status().queue.is_empty());
    for id in ["first", "first", "second"] {
        e.handle_reward("rw", "Alice", "hello", EventSub, Some(id))
            .await;
    }
    e.handle_reward("rw", "Alice", "hello", Chat, Some("msg2"))
        .await;
    e.handle_reward("rw", "Bob", "", EventSub, Some("third"))
        .await;
    assert_eq!(e.roulette.status().queue.len(), 3);
    e.on_redemption_update("second", "canceled");
    e.roulette.launch(roll(), false).unwrap();
    e.config.write().roulettes[0].tilt = 10;
    e.config.write().rewards[0].enabled = false;
    e.handle_reward("rw", "Alice", "", EventSub, Some("disabled"))
        .await;
    let jobs = e.roulette.status().queue;
    assert_eq!(jobs.len(), 3);
    for (job, viewer) in jobs.iter().zip(["Alice", "Bob", ""]) {
        let id = prepare(&mut main).await;
        assert_eq!(id, job.id);
        assert_eq!(job.viewer, viewer);
        e.hub.spin_ack(a, &id, "ready");
        packet(&mut main, "rouletteStart").await;
        finish(&e, a, &id);
        packet(&mut main, "rouletteStop").await;
    }
    assert_eq!(e.roulette.status().history.len(), 3);
    let restarted = engine(&dir);
    let (_c, _rx) = restarted.hub.connect("one", "new".into());
    restarted
        .handle_reward("rw", "Bob", "", EventSub, Some("third"))
        .await;
    assert!(restarted.roulette.status().queue.is_empty());
}

#[tokio::test]
async fn failed_preparation_and_interruption_after_start_are_distinct() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    let (a, mut main) = e.hub.connect("one", "obs".into());
    e.handle_reward("rw", "Bob", "", RewardSource::EventSub, Some("bad"))
        .await;
    let id = prepare(&mut main).await;
    e.hub.spin_ack(a, &id, "error");
    packet(&mut main, "rouletteStop").await;
    tokio::task::yield_now().await;
    assert_eq!(e.redemptions()[0].status, "pending");
    assert!(e.roulette.status().history.is_empty());
    e.roulette.launch(roll(), false).unwrap();
    let id = prepare(&mut main).await;
    e.hub.spin_ack(a, &id, "ready");
    let selected = packet(&mut main, "rouletteStart").await;
    e.roulette.cancel(&id);
    packet(&mut main, "rouletteStop").await;
    let s = e.roulette.status();
    assert_eq!(s.history[0].winner.as_deref(), selected["winner"].as_str());
    assert_eq!(s.history[0].phase, "uncertain");
}

#[tokio::test]
async fn skip_queue_reward_is_already_fulfilled_on_arrival() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    let event = serde_json::json!({
        "id":"already-done", "status":"fulfilled", "user_name":"Bob",
        "user_id":"user", "reward":{"id":"rw","title":"Задание"}
    });
    for msg in parse_notifications(
        "channel.channel_points_custom_reward_redemption.add",
        &event,
    ) {
        e.dispatch(msg).await;
    }
    tokio::task::yield_now().await;
    // Нет источника, но возвращать уже потраченные баллы нельзя.
    assert_eq!(e.redemptions()[0].status, "fulfilled");
    let (_, mut later) = e.hub.connect("one", "obs".into());
    assert!(later.try_recv().is_err());
    assert!(e.roulette.status().queue.is_empty());
}

#[tokio::test]
async fn unrecorded_result_is_neither_sent_nor_replayable() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir);
    std::fs::create_dir(dir.path().join("roulette-history.json")).unwrap();
    let (a, mut main) = e.hub.connect("one", "obs".into());
    e.roulette.launch(roll(), false).unwrap();
    let id = prepare(&mut main).await;
    e.hub.spin_ack(a, &id, "ready");
    packet(&mut main, "rouletteStop").await;
    let status = e.roulette.status();
    assert!(status.history.is_empty() && !status.issue.is_empty());
    assert!(e.roulette.replay(&id).is_err());
}
