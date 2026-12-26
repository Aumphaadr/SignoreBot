//! Интеграционный тест сервера оверлеев: ключ, страницы, медиа, WS.

use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::StreamExt;
use signorebot_lib::config::{Config, Overlay, SharedConfig};
use signorebot_lib::overlay::hub::OverlayHub;
use signorebot_lib::overlay::server::{serve, ServerState};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn server_end_to_end() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.mp3"), b"ID3fake").unwrap();
    std::fs::write(dir.path().join("evil.html"), b"<script>1</script>").unwrap();
    std::fs::write(dir.path().join("my.ttf"), b"custom").unwrap();
    let mut cfg = Config::default();
    cfg.normalize();
    cfg.network.overlay_key = "secret".into();
    cfg.overlays.push(Overlay { id: "o1".into(), name: "Аудио".into(), path: "audio".into(), fallback: None, fallback_enabled: false });
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let hub = OverlayHub::new();
    let state = ServerState { config, reader: Default::default(), hub: hub.clone(), media_dir: dir.path().to_path_buf(), start_time: 42 };
    let cancel = CancellationToken::new();
    let (addr, handle) = serve(state, 0, false, cancel.clone()).await.unwrap();
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // health — публичный
    let h: serde_json::Value = http.get(format!("{base}/api/health")).send().await.unwrap().json().await.unwrap();
    assert_eq!(h["startTime"], 42);

    // страница: без ключа 403, с ключом 200, неизвестный path 404
    assert_eq!(http.get(format!("{base}/overlay/audio")).send().await.unwrap().status(), 403);
    let page = http.get(format!("{base}/overlay/audio?key=secret")).send().await.unwrap();
    assert_eq!(page.status(), 200);
    assert!(page.text().await.unwrap().contains("SignoreBot Overlay"));
    assert_eq!(http.get(format!("{base}/overlay/nope?key=secret")).send().await.unwrap().status(), 404);
    // встроенные шрифты: страница объявляет @font-face, файл отдаётся без ключа, чужое имя — 404
    let page_text = http.get(format!("{base}/overlay/audio?key=secret")).send().await.unwrap().text().await.unwrap();
    assert!(page_text.contains("@font-face{font-family:\"Inter\""), "нет @font-face в странице оверлея");
    let jost = STANDARD.encode(include_bytes!("../fonts/Jost.ttf"));
    assert!(page_text.contains(&jost));
    assert!(page_text.contains("globalThis.SignoreFonts ="));
    assert!(!page_text.contains("/*__OVERLAY_FONTS__*/"));
    assert_eq!(http.get(format!("{base}/fonts/my.ttf")).send().await.unwrap().status(), 404);
    assert_eq!(http.get(format!("{base}/media/my.ttf")).send().await.unwrap().status(), 403);
    let mine = http.get(format!("{base}/media/my.ttf?key=secret")).header("Origin", "tauri://localhost").send().await.unwrap();
    assert_eq!(mine.headers()["access-control-allow-origin"], "tauri://localhost");
    assert_eq!(mine.bytes().await.unwrap().as_ref(), b"custom");
    let other = http.get(format!("{base}/media/my.ttf?key=secret")).header("Origin", "https://example.com").send().await.unwrap();
    assert!(!other.headers().contains_key("access-control-allow-origin"));
    let font = http.get(format!("{base}/fonts/Inter.ttf")).send().await.unwrap();
    assert_eq!(font.status(), 200);
    assert_eq!(font.headers().get("content-type").unwrap(), "font/ttf");
    assert!(font.bytes().await.unwrap().len() > 100_000);
    assert_eq!(http.get(format!("{base}/fonts/../Cargo.toml")).send().await.unwrap().status(), 404);
    assert_eq!(http.get(format!("{base}/fonts/nope.ttf")).send().await.unwrap().status(), 404);
    let frame = http.get(format!("{base}/chat-frame?fonts=Comfortaa")).send().await.unwrap();
    assert!(frame.headers()["content-security-policy"].to_str().unwrap().contains("sandbox allow-scripts"));
    let body = frame.text().await.unwrap();
    let data = body.split_once(r#"id="chat-fonts">"#).unwrap().1.split_once("</script>").unwrap().0;
    let faces: Vec<serde_json::Value> = serde_json::from_str(data).unwrap();
    assert_eq!(faces.len(), 2);
    for (family, bytes) in [("Comfortaa", include_bytes!("../fonts/Comfortaa.ttf").as_slice()), ("Jost", include_bytes!("../fonts/Jost.ttf").as_slice())] {
        let face = faces.iter().find(|f| f["family"] == family).unwrap();
        assert_eq!(STANDARD.decode(face["data"].as_str().unwrap()).unwrap().as_slice(), bytes);
    }
    assert!(!body.contains("id=\"builtin-code\""));
    let builtin = http.get(format!("{base}/chat-preset/strawberry")).send().await.unwrap();
    assert!(builtin.headers()["content-security-policy"].to_str().unwrap().contains("frame-ancestors 'self'"));
    assert!(builtin.text().await.unwrap().contains("id=\"builtin-code\""));
    let mono = http.get(format!("{base}/fonts/SourceCodePro-Regular.woff2")).send().await.unwrap();
    assert_eq!(mono.headers()["content-type"], "font/woff2");
    assert!(mono.bytes().await.unwrap().starts_with(b"wOF2"));
    for (id, family) in [
        ("inferno", "Noto Serif"), ("camp", "Noto Serif"), ("gm-screen", "Noto Serif"),
        ("win95", "Roboto"), ("journal", "Source Code Pro"), ("phosphor", "Source Code Pro"),
        ("neon", "Source Code Pro"), ("side-b", "Source Code Pro"), ("planetarium", "Montserrat"),
    ] {
        let body = http.get(format!("{base}/chat-preset/{id}")).send().await.unwrap().text().await.unwrap();
        let data = body.split_once(r#"id="chat-fonts">"#).unwrap().1.split_once("</script>").unwrap().0;
        let faces: Vec<serde_json::Value> = serde_json::from_str(data).unwrap();
        assert!(faces.iter().any(|f| f["family"] == family), "{id} needs {family} in OBS");
    }
    assert_eq!(http.get(format!("{base}/chat-preset/user_copy")).send().await.unwrap().status(), 404);

    // медиа: ключ, traversal, nosniff для не-медиа
    assert_eq!(http.get(format!("{base}/media/a.mp3")).send().await.unwrap().status(), 403);
    let m = http.get(format!("{base}/media/a.mp3?key=secret")).send().await.unwrap();
    assert_eq!(m.status(), 200);
    assert!(m.headers()["content-type"].to_str().unwrap().starts_with("audio/"));
    assert_eq!(http.get(format!("{base}/media/..%2Fconfig.json?key=secret")).send().await.unwrap().status(), 400);
    let e = http.get(format!("{base}/media/evil.html?key=secret")).send().await.unwrap();
    assert_eq!(e.headers()["content-type"], "application/octet-stream");
    assert_eq!(e.headers()["content-disposition"], "attachment");

    // WS: без ключа отказ; с ключом — config, затем pushed-сообщение
    let ws_base = format!("ws://{addr}/ws");
    assert!(tokio_tungstenite::connect_async(format!("{ws_base}?path=audio&key=bad")).await.is_err());
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("{ws_base}?path=audio&key=secret")).await.unwrap();
    let first = ws.next().await.unwrap().unwrap().into_text().unwrap();
    let v: serde_json::Value = serde_json::from_str(&first).unwrap();
    assert_eq!(v["command"], "config");
    assert_eq!(v["pauseBetweenMs"], 3000);
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert_eq!(hub.connections().len(), 1);
    assert!(hub.send_to_path("audio", r#"{"command":"playVideo"}"#));
    let second = ws.next().await.unwrap().unwrap().into_text().unwrap();
    assert!(second.contains("playVideo"));
    drop(ws);
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(hub.connections().is_empty());

    cancel.cancel();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(5), handle).await;
}

#[tokio::test]
async fn chat_reaches_only_assigned_sources_and_recovers_on_reconnect() {
    use signorebot_lib::{chat::ChatHub, config::ChatOutput};
    use serde_json::{json, Value};
    use tokio::time::{timeout, Duration};
    type Socket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;
    async fn receive(ws: &mut Socket) -> Value {
        let frame = timeout(Duration::from_secs(3), ws.next()).await.unwrap().unwrap().unwrap();
        serde_json::from_str(&frame.into_text().unwrap()).unwrap()
    }
    let dir = tempfile::tempdir().unwrap();
    let mut cfg = Config::default();
    cfg.network.overlay_key = "source-key".into();
    for path in ["chat", "media"] { cfg.overlays.push(Overlay { id: path.into(), path: path.into(), ..Default::default() }); }
    cfg.normalize();
    let config: SharedConfig = Arc::new(parking_lot::RwLock::new(cfg));
    let reader = Arc::new(ChatHub::default());
    reader.set_channel("host");
    let hub = OverlayHub::new();
    let cancel = CancellationToken::new();
    let state = ServerState { config: config.clone(), reader: reader.clone(), hub: hub.clone(), media_dir: dir.path().into(), start_time: 0 };
    let (addr, handle) = serve(state, 0, false, cancel.clone()).await.unwrap();
    let socket = |path| tokio_tungstenite::connect_async(format!("ws://{addr}/ws?key=source-key&path={path}"));
    let (mut chat, _) = socket("chat").await.unwrap();
    let (mut media, _) = socket("media").await.unwrap();
    assert_eq!(receive(&mut chat).await["command"], "config");
    assert_eq!(receive(&mut media).await["command"], "config");
    let output = ChatOutput {style_id:"glow".into(), width:320, height:800};
    config.write().chat_overlay.outputs.insert("chat".into(), output);
    hub.config_changed.send_replace(());
    let first = receive(&mut chat).await;
    assert_eq!(first["command"], "chatStyle");
    assert_eq!(first["layer"]["height"], 800);
    assert_eq!(first["layer"]["style"]["id"], "glow");
    assert!(first["layer"]["style"]["settings"].get("mutedLogins").is_none());
    reader.ingest("host", "channel.chat.message", "evt", "2020-01-01T10:00:00Z", &json!({"message_id":"line","message":{"text":"Привет"}}));
    assert_eq!(receive(&mut chat).await["snapshot"]["rows"][0]["fragments"][0]["text"], "Привет");
    assert!(hub.send_to_path("media", r#"{"command":"playVideo"}"#));
    assert_eq!(receive(&mut media).await["command"], "playVideo");
    let (mut other_scene, _) = socket("chat").await.unwrap();
    assert_eq!(receive(&mut other_scene).await["command"], "config");
    assert_eq!(receive(&mut other_scene).await["snapshot"]["rows"][0]["id"], "chat:line");
    for (preset, seconds) in [("captions", 14), ("lower-third", 12)] {
        let started = chrono::Utc::now().timestamp_millis();
        {
            let mut cfg = config.write();
            let before = cfg.chat_overlay.clone();
            cfg.chat_overlay.outputs.get_mut("chat").unwrap().style_id = preset.into();
            reader.update_overlay_outputs(&before, &cfg.chat_overlay);
        }
        hub.config_changed.send_replace(());
        let style = receive(&mut chat).await;
        assert_eq!(style["command"], "chatStyle");
        assert_eq!(style["layer"]["builtin"], preset);
        let row = &style["snapshot"]["rows"][0];
        assert_eq!(row["id"], "chat:line");
        assert_eq!(row["timestamp"], 1_577_872_800_000_i64);
        let until = row["visibleUntil"].as_i64().unwrap();
        assert!((started..=style["snapshot"]["now"].as_i64().unwrap()).contains(&(until - seconds * 1000)));
        assert_eq!(receive(&mut other_scene).await["snapshot"]["rows"][0], *row);
        let (mut reconnect, _) = socket("chat").await.unwrap();
        assert_eq!(receive(&mut reconnect).await["command"], "config");
        assert_eq!(receive(&mut reconnect).await["snapshot"]["rows"][0], *row);
    }
    reader.delete("line");
    for ws in [&mut chat, &mut other_scene] { assert_eq!(receive(ws).await["snapshot"]["rows"], json!([])); }
    config.write().chat_overlay.outputs.clear();
    hub.config_changed.send_replace(());
    for ws in [&mut chat, &mut other_scene] { assert_eq!(receive(ws).await, json!({"command":"chatStyle","layer":null})); }
    drop((chat, other_scene, media));
    cancel.cancel();
    timeout(Duration::from_secs(3), handle).await.unwrap().unwrap();
}
