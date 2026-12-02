//! Движок без сети: чат-команда → медиа в очередь оверлея; антиспам; права; кулдаун.

use signorebot_lib::config::*;
use signorebot_lib::engine::{Engine, Ids};
use signorebot_lib::overlay::hub::OverlayHub;
use signorebot_lib::paths::AppPaths;
use signorebot_lib::secrets::Secrets;
use signorebot_lib::twitch::accounts::AuthManager;
use signorebot_lib::twitch::eventsub::{parse_notification, ChatMessage, TwitchEvent};
#[allow(unused_imports)]
use signorebot_lib::config::{MediaSet, Response};
use signorebot_lib::twitch::helix::Helix;
use std::sync::Arc;

fn chat(login: &str, text: &str) -> TwitchEvent {
    TwitchEvent::Chat(ChatMessage {
        message_id: uuid::Uuid::new_v4().to_string(),
        user_id: "1".into(),
        user_login: login.into(),
        user_name: login.into(),
        text: text.into(),
        is_broadcaster: false,
        is_moderator: false,
        is_vip: false,
        is_subscriber: false,
        reward_id: None,
        is_announcement: false,
        reply_parent: None,
    })
}

#[tokio::test]
async fn command_sends_media_with_antispam_and_permissions() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlays.push(Overlay { id: "o1".into(), name: "Аудио".into(), path: "audio".into(), fallback: None, fallback_enabled: false });
    let mut cmd = Command { name: "звук".into(), aliases: vec!["snd".into()], ..Default::default() };
    cmd.response.media.enabled = true;
    cmd.response.media.file = "a.mp3".into();
    cmd.response.media.overlay = Some("o1".into());
    cmd.response.media.text.enabled = true;
    cmd.response.media.text.content = "от {user}: {message}".into();
    cfg.commands.push(cmd);
    let mut modcmd = Command { name: "mod".into(), permissions: vec!["moderators".into()], ..Default::default() };
    modcmd.response.media.enabled = true;
    modcmd.response.media.file = "m.mp3".into();
    cfg.commands.push(modcmd);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));

    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_id, mut rx) = hub.connect("audio", "test".into());

    // команда по алиасу, с аргументами → медиа с подставленным текстом
    engine.dispatch(chat("alice", "!SND привет мир")).await;
    let msg = rx.recv().await.unwrap();
    let v: serde_json::Value = serde_json::from_str(&msg).unwrap();
    assert_eq!(v["command"], "playVideo");
    assert_eq!(v["videoFile"], "a.mp3");
    assert_eq!(v["text"]["content"], "от alice: привет мир");

    // антиспам: тот же файл от той же alice сразу — отброшен; от bob — доставлен
    engine.dispatch(chat("alice", "!звук")).await;
    engine.dispatch(chat("bob", "!звук")).await;
    let msg = tokio::time::timeout(std::time::Duration::from_millis(200), rx.recv()).await.unwrap().unwrap();
    assert!(msg.contains("a.mp3"));
    assert!(tokio::time::timeout(std::time::Duration::from_millis(100), rx.recv()).await.is_err(), "лишнее сообщение");

    // права: не модератор — ничего
    engine.dispatch(chat("carol", "!mod")).await;
    assert!(tokio::time::timeout(std::time::Duration::from_millis(100), rx.recv()).await.is_err());

    // неизвестная команда и обычный текст — ничего
    engine.dispatch(chat("carol", "!nope")).await;
    engine.dispatch(chat("carol", "просто текст")).await;
    assert!(tokio::time::timeout(std::time::Duration::from_millis(100), rx.recv()).await.is_err());
}

fn msg(message_id: &str, user_id: &str, text: &str) -> TwitchEvent {
    TwitchEvent::Chat(ChatMessage {
        message_id: message_id.into(),
        user_id: user_id.into(),
        user_login: "streamer".into(),
        user_name: "streamer".into(),
        text: text.into(),
        is_broadcaster: user_id == "1",
        is_moderator: false,
        is_vip: false,
        is_subscriber: false,
        reward_id: None,
        is_announcement: false,
        reply_parent: None,
    })
}

fn media_engine(dir: &std::path::Path) -> (Arc<Engine>, tokio::sync::mpsc::Receiver<String>) {
    let paths = AppPaths::new(dir);
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlay_settings.antispam_window_ms = 0;
    cfg.overlays.push(Overlay { id: "o1".into(), name: "Аудио".into(), path: "audio".into(), fallback: None, fallback_enabled: false });
    let mut cmd = Command { name: "snd".into(), ..Default::default() };
    cmd.response.media.enabled = true;
    cmd.response.media.file = "a.mp3".into();
    cmd.response.media.overlay = Some("o1".into());
    cfg.commands.push(cmd);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_id, rx) = hub.connect("audio", "test".into());
    (engine, rx)
}

#[tokio::test]
async fn commands_in_replies_skip_only_the_parent_mention() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mut rx) = media_engine(dir.path());
    {
        let mut cfg = engine.config.write();
        cfg.commands[0].aliases = vec!["sound".into()];
        cfg.commands[0].response.media.text.enabled = true;
        cfg.commands[0].response.media.text.content = "{user}: {message}".into();
    }
    let parent = serde_json::json!({
        "parent_message_id": "original", "parent_message_body": "!snd original text",
        "parent_user_login": "parent", "parent_user_name": "Собеседник"
    });
    let cases = [
        ("@Parent !SND привет мир", parent.clone(), Some("привет мир")),
        ("@Собеседник !sound @bob привет", parent.clone(), Some("@bob привет")),
        ("@parent\t  !snd", parent.clone(), Some("")),
        ("!snd без упоминания", parent.clone(), Some("без упоминания")),
        ("!snd обычная команда", serde_json::Value::Null, Some("обычная команда")),
        ("@parent !snd", serde_json::Value::Null, None),
        ("@parent !snd", serde_json::json!({}), None),
        ("@parent_extra !snd", parent.clone(), None),
        ("@other !snd", parent.clone(), None),
        ("@parent текст !snd", parent.clone(), None),
        ("@parent ! snd", parent.clone(), None),
        ("@parent !missing", parent.clone(), None),
        ("@parent", parent.clone(), None),
        ("  !snd", parent.clone(), None),
        ("@parent спасибо", parent, None),
    ];
    for (text, reply, args) in cases {
        let payload = serde_json::json!({
            "message_id": uuid::Uuid::new_v4().to_string(), "chatter_user_id": "2", "chatter_user_login": "alice",
            "chatter_user_name": "Alice", "message": { "text": text }, "reply": reply,
            "channel_points_custom_reward_id": null
        });
        let event = parse_notification("channel.chat.message", &payload).unwrap();
        let TwitchEvent::Chat(ref message) = event else { panic!() };
        assert_eq!(message.text, text, "исходный текст нужен модерации и наградам");
        engine.dispatch(event).await;
        if let Some(args) = args {
            let v: serde_json::Value = serde_json::from_str(&rx.try_recv().expect(text)).unwrap();
            assert_eq!(v["videoFile"], "a.mp3", "{text}");
            assert_eq!(v["text"]["content"], format!("Alice: {args}"), "{text}");
        }
        assert!(rx.try_recv().is_err(), "лишний или неожиданный алёрт: {text}");
    }
}

/// Один аккаунт в обеих ролях: собственное эхо отсеивается по message_id,
/// а живые команды стримера работают.
#[tokio::test]
async fn same_account_echo_is_filtered_by_message_id() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mut rx) = media_engine(dir.path());
    engine.set_ids(Some(Ids { broadcaster_id: "1".into(), bot_id: "1".into() }));

    // «наше» сообщение (id запомнен при отправке) — игнорируется, даже если похоже на команду
    engine.remember_sent("echo-1");
    engine.dispatch(msg("echo-1", "1", "!snd")).await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(rx.try_recv().is_err(), "эхо бота не должно исполнять команду");

    // живое сообщение стримера с тем же user_id — команда срабатывает
    engine.dispatch(msg("live-2", "1", "!snd")).await;
    let v: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
    assert_eq!(v["videoFile"], "a.mp3");
}

/// Разные аккаунты: всё от бота отсеивается по автору, как и раньше.
#[tokio::test]
async fn separate_bot_account_messages_are_ignored_by_author() {
    let dir = tempfile::tempdir().unwrap();
    let (engine, mut rx) = media_engine(dir.path());
    engine.set_ids(Some(Ids { broadcaster_id: "1".into(), bot_id: "2".into() }));
    engine.dispatch(msg("x-1", "2", "!snd")).await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(rx.try_recv().is_err(), "сообщение от отдельного бота не команда");
    engine.dispatch(msg("x-2", "1", "!snd")).await;
    assert!(rx.recv().await.is_some(), "стример с отдельным ботом — команда работает");
}

fn overlay(id: &str, name: &str, path: &str, fallback: Option<Response>) -> Overlay {
    Overlay { id: id.into(), name: name.into(), path: path.into(), fallback_enabled: fallback.is_some(), fallback }
}

/// Оверлей с резервной реакцией: медиа не ждёт в очереди, резерв уходит на
/// другой оверлей; без резерва — старое поведение (очередь до подключения).
#[tokio::test]
async fn overlay_fallback_replaces_pending_queue() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlay_settings.antispam_window_ms = 0;
    let mut fb = Response::default();
    fb.media.enabled = true;
    fb.media.file = "wait.gif".into();
    fb.media.overlay = Some("o-b".into());
    cfg.overlays.push(overlay("o-a", "Видео", "video", Some(fb)));
    cfg.overlays.push(overlay("o-b", "Аудио", "audio", None));
    cfg.overlays.push(overlay("o-c", "VIPS", "vips", None));
    let mut a = Command { name: "a".into(), ..Default::default() };
    a.response.media.enabled = true; a.response.media.file = "a.mp4".into(); a.response.media.overlay = Some("o-a".into());
    let mut c = Command { name: "c".into(), ..Default::default() };
    c.response.media.enabled = true; c.response.media.file = "c.mp4".into(); c.response.media.overlay = Some("o-c".into());
    cfg.commands.push(a); cfg.commands.push(c);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_ib, mut rx_b) = hub.connect("audio", "t".into());

    // «Видео» не подключён, у него резерв → резервное медиа уходит на «Аудио»
    engine.dispatch(chat("alice", "!a")).await;
    let v: serde_json::Value = serde_json::from_str(&rx_b.recv().await.unwrap()).unwrap();
    assert_eq!(v["videoFile"], "wait.gif");
    // и в отложенной очереди «Видео» ничего нет: подключившись, он не получит a.mp4
    let (_ia, mut rx_a) = hub.connect("video", "t".into());
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(rx_a.try_recv().is_err(), "с резервом медиа не должно ждать в очереди");

    // «VIPS» без резерва: медиа ждёт и приходит при подключении
    engine.dispatch(chat("bob", "!c")).await;
    let (_ic, mut rx_c) = hub.connect("vips", "t".into());
    let v: serde_json::Value = serde_json::from_str(&rx_c.recv().await.unwrap()).unwrap();
    assert_eq!(v["videoFile"], "c.mp4");
}

/// Награда с медиа на выключенный оверлей попадает в список невыполненных
/// погашений; закрытие погашения в Twitch (EventSub) меняет статус.
#[tokio::test]
async fn unavailable_overlay_records_pending_redemption() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlays.push(overlay("o-a", "Видео", "video", None));
    let mut rw = Reward { reward_id: "rw-1".into(), reward_title: "Бу!".into(), ..Default::default() };
    rw.response.media.enabled = true; rw.response.media.file = "boo.mp4".into(); rw.response.media.overlay = Some("o-a".into());
    cfg.rewards.push(rw);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    engine.dispatch(TwitchEvent::Redemption { user_id: "1".into(), redemption_id: "red-1".into(), reward_id: "rw-1".into(), reward_title: "Бу!".into(), user_name: "carol".into(), user_input: String::new() }).await;
    let list = engine.redemptions();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].status, "pending");
    assert_eq!(list[0].user, "carol");
    assert!(list[0].reason.contains("Видео"));
    // файл записан и переживает перезапуск движка
    assert!(dir.path().join("redemptions.json").exists());
    // модератор вернул баллы в очереди Twitch → статус canceled
    engine.dispatch(TwitchEvent::RedemptionUpdate { redemption_id: "red-1".into(), reward_id: "rw-1".into(), status: "canceled".into() }).await;
    assert_eq!(engine.redemptions()[0].status, "canceled");
    engine.dismiss_redemption("red-1");
    assert_eq!(engine.redemptions()[0].status, "dismissed");
}

/// Награда с возвратом баллов: медиа для выключенного оверлея не ждёт в
/// очереди (иначе зритель получил бы и баллы, и медиа через полминуты).
#[tokio::test]
async fn refund_reward_does_not_queue_media() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlays.push(overlay("o-a", "Аудио", "audio", None));
    let mut rw = Reward { reward_id: "rw-1".into(), reward_title: "Привет".into(), managed: true, refund_if_unavailable: true, ..Default::default() };
    rw.response.media.enabled = true; rw.response.media.file = "hi.mp3".into(); rw.response.media.overlay = Some("o-a".into());
    let mut plain = Reward { reward_id: "rw-2".into(), reward_title: "Обычная".into(), ..Default::default() };
    plain.response.media.enabled = true; plain.response.media.file = "plain.mp3".into(); plain.response.media.overlay = Some("o-a".into());
    cfg.rewards.push(rw); cfg.rewards.push(plain);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    engine.dispatch(TwitchEvent::Redemption { user_id: "1".into(), redemption_id: "r1".into(), reward_id: "rw-1".into(), reward_title: "Привет".into(), user_name: "dan".into(), user_input: String::new() }).await;
    engine.dispatch(TwitchEvent::Redemption { user_id: "1".into(), redemption_id: "r2".into(), reward_id: "rw-2".into(), reward_title: "Обычная".into(), user_name: "eve".into(), user_input: String::new() }).await;
    // возврат без прав не прошёл, но запись есть; обычная награда — тоже в списке
    assert_eq!(engine.redemptions().len(), 2);
    // оверлей подключился: приходит только медиа обычной награды
    let (_i, mut rx) = hub.connect("audio", "t".into());
    let v: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
    assert_eq!(v["videoFile"], "plain.mp3");
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(rx.try_recv().is_err(), "медиа награды с возвратом не должно быть в очереди");
}

/// Чат опередил EventSub: реакция выполнена по чату, но учёт погашения
/// (список невыполненных) всё равно происходит по событию EventSub.
#[tokio::test]
async fn chat_first_redemption_still_recorded() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlays.push(overlay("o-a", "Видео", "video", None));
    let mut rw = Reward { reward_id: "rw-1".into(), reward_title: "Скажи".into(), ..Default::default() };
    rw.response.media.enabled = true; rw.response.media.file = "say.mp4".into(); rw.response.media.overlay = Some("o-a".into());
    cfg.rewards.push(rw);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    // сообщение чата с признаком награды пришло первым
    let mut m = chat("frank", "привет всем");
    if let TwitchEvent::Chat(ref mut c) = m { c.reward_id = Some("rw-1".into()); }
    engine.dispatch(m).await;
    assert!(engine.redemptions().is_empty(), "по чату id погашения нет — записи быть не должно");
    // следом — событие погашения с тем же зрителем и текстом
    engine.dispatch(TwitchEvent::Redemption { user_id: "1".into(), redemption_id: "red-9".into(), reward_id: "rw-1".into(), reward_title: "Скажи".into(), user_name: "frank".into(), user_input: "привет всем".into() }).await;
    let list = engine.redemptions();
    assert_eq!(list.len(), 1, "учёт погашения должен довершиться по EventSub");
    assert_eq!(list[0].redemption_id, "red-9");
    assert_eq!(list[0].status, "pending");
    // и медиа при этом отправлено один раз (лежит в очереди одно сообщение)
    assert_eq!(hub.pending_count("video"), 1);
}

/// Кулдаун на зрителя: тот же зритель ждёт, другой — проходит.
#[tokio::test]
async fn per_user_cooldown() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlay_settings.antispam_window_ms = 0;
    cfg.overlays.push(overlay("o-a", "Аудио", "audio", None));
    let mut cmd = Command { name: "дзынь".into(), cooldown_user_sec: 60, ..Default::default() };
    cmd.response.media.enabled = true; cmd.response.media.file = "ding.mp3".into(); cmd.response.media.overlay = Some("o-a".into());
    cfg.commands.push(cmd);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_i, mut rx) = hub.connect("audio", "t".into());
    engine.dispatch(chat("alice", "!дзынь")).await;
    engine.dispatch(chat("alice", "!дзынь")).await; // кулдаун — игнор
    engine.dispatch(chat("bob", "!дзынь")).await;   // другой зритель — проходит
    let mut got = 0;
    while rx.try_recv().is_ok() { got += 1; }
    assert_eq!(got, 2);
}

/// «Стоп» у неподключённого оверлея выбрасывает отложенную очередь.
#[test]
fn clear_pending_drops_queue() {
    let hub = OverlayHub::new();
    assert!(!hub.send_to_path("audio", "{\"a\":1}"));
    assert!(!hub.send_to_path("audio", "{\"a\":2}"));
    assert_eq!(hub.pending_count("audio"), 2);
    assert_eq!(hub.clear_pending("audio"), 2);
    assert_eq!(hub.pending_count("audio"), 0);
}

/// Алерт без файла: включённый текст уходит на оверлей и без медиафайла.
#[tokio::test]
async fn text_only_alert_is_sent() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlays.push(overlay("o-a", "Видео", "video", None));
    let mut cmd = Command { name: "привет".into(), ..Default::default() };
    cmd.response.media.enabled = true;
    cmd.response.media.overlay = Some("o-a".into());
    cmd.response.media.text.enabled = true;
    cmd.response.media.text.content = "Привет, {user}!".into();
    cmd.response.media.image_duration_sec = Some(3.0);
    let mut empty = Command { name: "пусто".into(), ..Default::default() };
    empty.response.media.enabled = true; // ни файла, ни текста — на оверлей ничего не идёт
    cfg.commands.push(cmd); cfg.commands.push(empty);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_i, mut rx) = hub.connect("video", "t".into());
    engine.dispatch(chat("gina", "!привет")).await;
    let v: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
    assert_eq!(v["videoFile"], "");
    assert_eq!(v["text"]["content"], "Привет, gina!");
    assert_eq!(v["duration"], 3.0);
    engine.dispatch(chat("gina", "!пусто")).await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(rx.try_recv().is_err(), "пустое медиа отправляться не должно");
}

/// Набор медиа: за два круга каждый файл сыграл по разу, подряд повторов нет;
/// пустой набор ничего не отправляет.
#[tokio::test]
async fn media_set_plays_without_repeats() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlay_settings.antispam_window_ms = 0;
    cfg.overlays.push(overlay("o-a", "Видео", "video", None));
    cfg.media_sets.push(MediaSet { id: "s1".into(), name: "Крики".into(), files: vec!["a.mp4".into(), "b.mp4".into(), "c.mp4".into()] });
    cfg.media_sets.push(MediaSet { id: "s2".into(), name: "Пусто".into(), files: vec![] });
    let mut rnd = Command { name: "rnd".into(), ..Default::default() };
    rnd.response.media.enabled = true; rnd.response.media.set = Some("s1".into()); rnd.response.media.overlay = Some("o-a".into());
    let mut empty = Command { name: "empty".into(), ..Default::default() };
    empty.response.media.enabled = true; empty.response.media.set = Some("s2".into()); empty.response.media.overlay = Some("o-a".into());
    let mut gone = Command { name: "gone".into(), ..Default::default() };
    gone.response.media.enabled = true; gone.response.media.set = Some("nope".into()); gone.response.media.overlay = Some("o-a".into());
    cfg.commands.push(rnd); cfg.commands.push(empty); cfg.commands.push(gone);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_i, mut rx) = hub.connect("video", "t".into());
    let mut played = Vec::new();
    for _ in 0..6 {
        engine.dispatch(chat("kim", "!rnd")).await;
        let v: serde_json::Value = serde_json::from_str(&rx.recv().await.unwrap()).unwrap();
        played.push(v["videoFile"].as_str().unwrap().to_string());
        assert!(v["secondaryFile"].is_null());
    }
    let mut first: Vec<_> = played[..3].to_vec(); first.sort();
    assert_eq!(first, vec!["a.mp4", "b.mp4", "c.mp4"], "первый круг — все файлы по разу: {played:?}");
    let mut second: Vec<_> = played[3..].to_vec(); second.sort();
    assert_eq!(second, vec!["a.mp4", "b.mp4", "c.mp4"], "второй круг — все файлы по разу: {played:?}");
    for w in played.windows(2) { assert_ne!(w[0], w[1], "повтор подряд: {played:?}"); }
    engine.dispatch(chat("kim", "!empty")).await;
    engine.dispatch(chat("kim", "!gone")).await;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(rx.try_recv().is_err(), "пустой или пропавший набор ничего не отправляет");
}

/// Антиспам для набора считается по набору, а не по выпавшему файлу.
#[tokio::test]
async fn media_set_antispam_is_per_set() {
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlay_settings.antispam_window_ms = 5000;
    cfg.overlays.push(overlay("o-a", "Видео", "video", None));
    cfg.media_sets.push(MediaSet { id: "s1".into(), name: "Крики".into(), files: vec!["a.mp4".into(), "b.mp4".into()] });
    let mut rnd = Command { name: "rnd".into(), ..Default::default() };
    rnd.response.media.enabled = true; rnd.response.media.set = Some("s1".into()); rnd.response.media.overlay = Some("o-a".into());
    cfg.commands.push(rnd);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_i, mut rx) = hub.connect("video", "t".into());
    engine.dispatch(chat("kim", "!rnd")).await;
    engine.dispatch(chat("kim", "!rnd")).await; // тот же зритель сразу — антиспам, хотя файл выпал бы другой
    engine.dispatch(chat("lee", "!rnd")).await; // другой зритель — проходит
    let mut got = 0;
    while rx.try_recv().is_ok() { got += 1; }
    assert_eq!(got, 2);
}

/// Хайповоз: реакция «новый уровень» — только когда уровень вырос, не на каждый вклад.
#[tokio::test]
async fn hype_train_level_reaction_fires_once_per_level() {
    use signorebot_lib::config::EventReaction;
    let dir = tempfile::tempdir().unwrap();
    let paths = AppPaths::new(dir.path());
    paths.ensure_dirs().unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.overlay_settings.antispam_window_ms = 0;
    cfg.overlays.push(overlay("o-a", "Видео", "video", None));
    let mut lvl = EventReaction { enabled: true, ..Default::default() };
    lvl.response.media.enabled = true; lvl.response.media.file = "level.mp4".into(); lvl.response.media.overlay = Some("o-a".into());
    lvl.response.media.text.enabled = true; lvl.response.media.text.content = "Уровень {level}, лучший — {topUser}".into();
    cfg.events.insert("hypeTrainLevel".into(), lvl);
    let mut end = EventReaction { enabled: true, ..Default::default() };
    end.response.media.enabled = true; end.response.media.file = "end.mp4".into(); end.response.media.overlay = Some("o-a".into());
    cfg.events.insert("hypeTrainEnd".into(), end);
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let auth = AuthManager::new("cid".into(), Secrets::file_only(&paths));
    let helix = Arc::new(Helix::new(Arc::clone(&auth)));
    let hub = OverlayHub::new();
    let engine = Engine::new(config, auth, helix, hub.clone(), paths.deleted_messages_log());
    let (_i, mut rx) = hub.connect("video", "t".into());
    let ht = |level: u64, progress: u64| TwitchEvent::HypeTrainProgress { id: "ht1".into(), level, total: 1000, progress, goal: 1600, top_user: "Fan".into(), top_type: "bits".into(), top_total: 500 };
    engine.dispatch(TwitchEvent::HypeTrainBegin { id: "ht1".into(), level: 1, total: 300, progress: 300, goal: 1600, top_user: "Fan".into(), top_type: "bits".into(), top_total: 300 }).await;
    engine.dispatch(ht(1, 900)).await;  // вклад без нового уровня — тишина
    engine.dispatch(ht(2, 100)).await;  // уровень 2 — реакция
    engine.dispatch(ht(2, 800)).await;  // ещё вклад — тишина
    engine.dispatch(ht(3, 50)).await;   // уровень 3 — реакция
    engine.dispatch(TwitchEvent::HypeTrainEnd { id: "ht1".into(), level: 3, total: 4000, top_user: "Fan".into(), top_type: "bits".into(), top_total: 900 }).await;
    let mut got = Vec::new();
    while let Ok(m) = rx.try_recv() { got.push(serde_json::from_str::<serde_json::Value>(&m).unwrap()); }
    let files: Vec<&str> = got.iter().map(|v| v["videoFile"].as_str().unwrap()).collect();
    assert_eq!(files, vec!["level.mp4", "level.mp4", "end.mp4"], "{files:?}");
    assert_eq!(got[0]["text"]["content"], "Уровень 2, лучший — Fan");
    assert_eq!(got[1]["text"]["content"], "Уровень 3, лучший — Fan");
}
