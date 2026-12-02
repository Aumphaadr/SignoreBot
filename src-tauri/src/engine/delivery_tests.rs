use super::*;
use crate::config::{
    AnnouncementColor, ChatResponse, Command, Component, EventReaction, Overlay, Reward,
};
use crate::paths::AppPaths;
use crate::secrets::{Secrets, TokenPair};
use crate::twitch::{auth::ANNOUNCEMENTS_SCOPE, eventsub::parse_notifications};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode, Uri},
    response::IntoResponse,
    routing::{patch, post},
    Json, Router,
};
use serde_json::{json, Value};
use tokio::sync::mpsc;

struct Post {
    at: Instant,
    uri: Uri,
    body: Value,
    token: String,
}

#[derive(Clone)]
struct MockApi {
    requests: mpsc::UnboundedSender<Post>,
    rate_limited: Arc<std::sync::atomic::AtomicBool>,
}

async fn receive(
    State(mock): State<MockApi>,
    uri: Uri,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> axum::response::Response {
    let announcement = uri.path() == "/chat/announcements";
    let text = body["message"].as_str().unwrap_or_default();
    let parent = body["reply_parent_message_id"].as_str();
    let response = if announcement
        && text == "retry"
        && !mock
            .rate_limited
            .swap(true, std::sync::atomic::Ordering::SeqCst)
    {
        (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"message":"slow down"})),
        )
            .into_response()
    } else if announcement && text == "forbidden" {
        (
            StatusCode::FORBIDDEN,
            Json(json!({"message":"not a moderator"})),
        )
            .into_response()
    } else if announcement || body.get("status").is_some() {
        StatusCode::NO_CONTENT.into_response()
    } else if parent == Some("deleted") {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({"message":"The ID in the reply_parent_message_id field is not valid."})),
        )
            .into_response()
    } else if parent == Some("held") {
        Json(json!({"data":[{"is_sent":false, "message_id":"", "drop_reason":{"code":"automod_held","message":"held for review"}}]})).into_response()
    } else if parent == Some("missing") {
        Json(json!({"data":[{"is_sent":false, "message_id":"", "drop_reason":{"code":"msg_rejected","message":"Parent message was not found"}}]})).into_response()
    } else if parent == Some("unknown") {
        StatusCode::BAD_GATEWAY.into_response()
    } else {
        Json(json!({"data":[{"is_sent":true,"message_id":uuid::Uuid::new_v4().to_string()}]}))
            .into_response()
    };
    let token = headers["authorization"].to_str().unwrap().to_owned();
    mock.requests
        .send(Post {
            at: Instant::now(),
            uri,
            body,
            token,
        })
        .unwrap();
    response
}

struct Channel {
    engine: Arc<Engine>,
    requests: mpsc::UnboundedReceiver<Post>,
    _dir: tempfile::TempDir,
}

impl Channel {
    async fn new(shared: bool, announcements: bool) -> Self {
        Self::with_routes(shared, announcements, Router::new()).await
    }

    async fn with_routes(shared: bool, announcements: bool, routes: Router) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, requests) = mpsc::unbounded_channel();
        let mock = MockApi {
            requests: tx,
            rate_limited: Arc::default(),
        };
        let app = Router::new()
            .route("/chat/messages", post(receive))
            .route("/chat/announcements", post(receive))
            .route("/channel_points/custom_rewards/redemptions", patch(receive))
            .with_state(mock)
            .merge(routes);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(dir.path());
        paths.ensure_dirs().unwrap();
        let secrets = Secrets::file_only(&paths);
        for (role, token) in [
            (AccountKind::Bot, "bot"),
            (AccountKind::Broadcaster, "host"),
        ] {
            let mut scopes = vec!["user:write:chat".into()];
            if role == AccountKind::Broadcaster {
                scopes.push("channel:manage:redemptions".into());
            }
            if announcements {
                scopes.push(ANNOUNCEMENTS_SCOPE.into());
            }
            secrets
                .set(
                    role,
                    &TokenPair {
                        access_token: token.into(),
                        refresh_token: String::new(),
                        expires_at: 0,
                        scopes,
                    },
                )
                .unwrap();
        }
        let auth = AuthManager::new("test".into(), secrets);
        auth.set_shared(shared);
        let helix = Arc::new(Helix::at(auth.clone(), &base));
        let engine = Engine::new(
            Default::default(),
            auth,
            helix,
            OverlayHub::new(),
            paths.deleted_messages_log(),
        );
        engine.set_ids(Some(Ids {
            broadcaster_id: "host".into(),
            bot_id: if shared { "host" } else { "bot" }.into(),
        }));
        engine.reader.set_channel("host");
        Self {
            engine,
            requests,
            _dir: dir,
        }
    }

    async fn next(&mut self) -> Post {
        tokio::time::timeout(Duration::from_secs(8), self.requests.recv())
            .await
            .expect("chat request")
            .unwrap()
    }

    async fn event(&self, kind: &str, data: Value) {
        self.engine.reader.ingest("host", kind, "", "", &data);
        for ev in parse_notifications(kind, &data) {
            self.engine.dispatch(ev).await;
        }
    }
}

#[tokio::test]
async fn moderator_shoutout_during_helix_lookup_delays_the_post_and_preserves_the_next_guest() {
    use axum::{extract::Query, routing::get};
    use tokio::sync::{Notify, Semaphore};
    let looking = Arc::new(Notify::new());
    let release = Arc::new(Semaphore::new(0));
    let (posts, mut received) = mpsc::unbounded_channel();
    let lookup = {
        let looking = looking.clone();
        let release = release.clone();
        move |Query(query): Query<HashMap<String, String>>| {
            let looking = looking.clone();
            let release = release.clone();
            async move {
                let login = &query["login"];
                looking.notify_one();
                release.acquire().await.unwrap().forget();
                Json(json!({"data":[{"id":format!("id-{login}"), "login":login, "display_name":login}]}))
            }
        }
    };
    let shoutout = move |Query(query): Query<HashMap<String, String>>| async move {
        posts.send(query).unwrap();
        StatusCode::NO_CONTENT
    };
    let routes = Router::new().route("/users", get(lookup)).route("/chat/shoutouts", post(shoutout));
    let channel = Channel::with_routes(false, false, routes).await;
    let engine = &channel.engine;
    engine.shoutout.enqueue_manual("alice").unwrap();
    engine.shoutout.enqueue_manual("bob").unwrap();
    let step = tokio::spawn({ let engine = engine.clone(); async move { engine.shoutout_step().await } });
    tokio::time::timeout(Duration::from_secs(5), looking.notified()).await.unwrap();
    let started = chrono::Utc::now() - chrono::TimeDelta::seconds(118);
    channel.event("channel.shoutout.create", json!({
        "broadcaster_user_id":"host", "moderator_user_id":"mod", "moderator_user_login":"mod",
        "to_broadcaster_user_id":"id-bob", "to_broadcaster_user_login":"bob", "started_at":started,
        "cooldown_ends_at":started + chrono::TimeDelta::minutes(2), "target_cooldown_ends_at":started + chrono::TimeDelta::hours(1)
    })).await;
    release.add_permits(2);
    assert!(step.await.unwrap());
    assert!(received.try_recv().is_err());
    assert_eq!(engine.shoutout.status().queue[0].username, "alice");
    tokio::time::timeout(Duration::from_secs(6), async { while engine.shoutout_step().await {} }).await.unwrap();
    let query = received.try_recv().unwrap();
    assert_eq!(query["to_broadcaster_id"], "id-alice");
    assert_eq!(query["from_broadcaster_id"], "host");
    assert!(received.try_recv().is_err());
    assert!(engine.shoutout.status().queue.is_empty());
}

#[tokio::test]
async fn helix_bucket_reset_drives_shoutouts_only_when_the_bucket_is_empty() {
    use axum::routing::get;
    for (remaining, retry_after, seconds) in [("42", None, 120), ("0", None, 300), ("42", Some("20"), 20)] {
        let routes = Router::new()
            .route("/users", get(|| async { Json(json!({"data":[{"id":"id-alice", "login":"alice", "display_name":"Alice"}]})) }))
            .route("/chat/shoutouts", post(move || async move {
                let mut headers = HeaderMap::new();
                headers.insert("ratelimit-remaining", remaining.parse().unwrap());
                headers.insert("ratelimit-reset", (chrono::Utc::now().timestamp() + 300).to_string().parse().unwrap());
                if let Some(after) = retry_after { headers.insert("retry-after", after.parse().unwrap()); }
                (StatusCode::TOO_MANY_REQUESTS, headers, Json(json!({"message":"No further shoutout for two minutes."})))
            }));
        let channel = Channel::with_routes(false, false, routes).await;
        for guest in ["alice", "bob"] { channel.engine.shoutout.enqueue_manual(guest).unwrap(); }
        assert!(channel.engine.shoutout_step().await);
        let st = channel.engine.shoutout.status();
        assert_eq!(st.queue.len(), 2);
        assert_eq!(st.queue[0].username, "alice");
        assert_eq!(st.queue[0].attempts, 0);
        assert!(((seconds - 3) * 1000..=seconds * 1000).contains(&st.cooldown_remaining_ms));
    }
}

fn response(delivery: ChatDelivery, text: &str) -> Response {
    Response {
        chat: ChatResponse {
            enabled: true,
            delivery,
            announcement_color: AnnouncementColor::Purple,
            components: vec![Component::Static { value: text.into() }],
        },
        ..Default::default()
    }
}

fn message(id: &str, user: &str, text: &str) -> Value {
    json!({"message_id":id, "chatter_user_id":user, "chatter_user_login":user, "chatter_user_name":user, "message":{"text":text}})
}

#[tokio::test]
async fn messages_replies_and_definitive_parent_failure() {
    let mut channel = Channel::new(false, false).await;
    for (mode, parent, expected) in [
        (ChatDelivery::Message, "original", None),
        (ChatDelivery::Reply, "original", Some("original")),
        (ChatDelivery::Reply, "", None),
        (ChatDelivery::Reply, "deleted", Some("deleted")),
        (ChatDelivery::Reply, "held", Some("held")),
        (ChatDelivery::Reply, "missing", Some("missing")),
        (ChatDelivery::Reply, "unknown", Some("unknown")),
    ] {
        let ctx = ActionCtx {
            reply_to: ReplyTarget::message(parent),
            ..Default::default()
        };
        let out = channel
            .engine
            .execute_full(&response(mode, "hello"), &ctx)
            .await;
        assert_eq!(out.chat_sent, !matches!(parent, "held" | "unknown"));
        let sent = channel.next().await;
        assert_eq!(sent.uri.path(), "/chat/messages");
        assert_eq!(sent.token, "Bearer bot");
        assert_eq!(sent.body["sender_id"], "bot");
        assert_eq!(
            sent.body
                .get("reply_parent_message_id")
                .and_then(Value::as_str),
            expected
        );
        if matches!(parent, "deleted" | "missing") {
            assert!(channel
                .next()
                .await
                .body
                .get("reply_parent_message_id")
                .is_none());
        }
    }
    assert!(channel.requests.try_recv().is_err());
}

#[tokio::test]
async fn announcements_use_the_selected_sender_and_preserve_manual_commands() {
    for shared in [false, true] {
        let mut channel = Channel::new(shared, true).await;
        let sender = if shared { "host" } else { "bot" };
        let ctx = ActionCtx {
            reply_to: ReplyTarget::message("irrelevant"),
            ..Default::default()
        };
        let out = channel
            .engine
            .execute_full(&response(ChatDelivery::Announcement, "!sound"), &ctx)
            .await;
        assert!(out.chat_sent);
        let sent = channel.next().await;
        assert_eq!(
            sent.uri.to_string(),
            format!("/chat/announcements?broadcaster_id=host&moderator_id={sender}")
        );
        assert_eq!(sent.body, json!({"message":"!sound","color":"purple"}));
        assert_eq!(sent.token, format!("Bearer {sender}"));
        channel.engine.config.write().commands.push(Command {
            name: "sound".into(),
            response: response(ChatDelivery::Reply, "played"),
            ..Default::default()
        });
        if shared {
            // Even the same ordinary command from the streamer is independent of the pending announcement.
            channel
                .event("channel.chat.message", message("manual", sender, "!sound"))
                .await;
            assert_eq!(
                channel.next().await.body["reply_parent_message_id"],
                "manual"
            );
        }
        let mut notice = message("own-announcement", sender, "!sound");
        notice["notice_type"] = json!("announcement");
        if shared {
            // EventSub's socket feeds the reader while dispatch handles the first, plain copy.
            let reader = Arc::clone(&channel.engine.reader);
            let raw_notice = notice.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(25)).await;
                reader.ingest("host", "channel.chat.notification", "", "", &raw_notice);
            });
            channel
                .event(
                    "channel.chat.message",
                    message("own-announcement", sender, "!sound"),
                )
                .await;
        }
        channel.event("channel.chat.notification", notice).await;
        assert!(
            channel
                .engine
                .reader
                .entry("chat:own-announcement")
                .unwrap()
                .sent_by_bot
        );
        assert!(channel.requests.try_recv().is_err());
    }
    let channel = Channel::new(false, false).await;
    assert!(
        !channel
            .engine
            .execute_full(
                &response(ChatDelivery::Announcement, "test"),
                &ActionCtx::default()
            )
            .await
            .chat_sent
    );
    assert!(channel.engine.say("обычный чат работает").await);
    let mut channel = Channel::new(false, true).await;
    assert!(
        !channel
            .engine
            .execute_full(
                &response(ChatDelivery::Announcement, "forbidden"),
                &ActionCtx::default()
            )
            .await
            .chat_sent
    );
    assert_eq!(channel.next().await.uri.path(), "/chat/announcements");
    assert!(channel.requests.try_recv().is_err());
}

#[tokio::test]
async fn announcement_queue_honors_channel_limit_and_cancels_on_stop() {
    let mut channel = Channel::new(false, true).await;
    let outbox = channel.engine.outbox.lock().clone().unwrap();
    let first = outbox.announce("retry".into(), AnnouncementColor::Green);
    let second = outbox.announce("second".into(), AnnouncementColor::Primary);
    let a = channel.next().await;
    assert!(first.await.unwrap());
    let b = channel.next().await;
    assert_eq!(a.body, b.body);
    assert!(b.at.duration_since(a.at) >= Duration::from_secs(2));
    assert!(second.await.unwrap());
    let c = channel.next().await;
    assert_eq!(c.body["message"], "second");
    assert!(c.at.duration_since(b.at) >= Duration::from_secs(2));
    let queued = outbox.announce("old channel".into(), AnnouncementColor::Primary);
    channel.engine.set_ids(None);
    assert!(!queued.await.unwrap_or(false));
    assert!(channel.requests.try_recv().is_err());
}

#[tokio::test]
async fn reward_text_joins_once_in_both_orders_and_ambiguous_purchases_remain_separate() {
    let mut channel = Channel::new(false, false).await;
    let mut reaction = response(ChatDelivery::Reply, "text-{message}");
    reaction.media.enabled = true;
    reaction.media.file = "sound.mp3".into();
    reaction.media.overlay = Some("overlay".into());
    {
        let mut cfg = channel.engine.config.write();
        cfg.overlay_settings.antispam_window_ms = 0;
        cfg.overlays.push(Overlay {
            id: "overlay".into(),
            path: "alerts".into(),
            ..Default::default()
        });
        cfg.rewards.push(Reward {
            reward_id: "rw".into(),
            reward_title: "reward".into(),
            managed: true,
            refund_if_unavailable: true,
            response: reaction,
            ..Default::default()
        });
    }
    let (connection, mut media) = channel.engine.hub.connect("alerts", "test".into());
    let chat = |id: &str, text: &str| {
        let mut m = message(id, "viewer", text);
        m["channel_points_custom_reward_id"] = json!("rw");
        m
    };
    let redeemed = |id: &str, text: &str| json!({"id":id,"user_id":"viewer","user_login":"viewer","user_name":"viewer","user_input":text,"reward":{"id":"rw","title":"reward"}});
    let redemption = "channel.channel_points_custom_reward_redemption.add";
    channel
        .event("channel.chat.message", chat("m1", "first"))
        .await;
    channel.event(redemption, redeemed("r1", "first")).await;
    channel.event(redemption, redeemed("r2", "second")).await;
    channel
        .event("channel.chat.message", chat("m2", "second"))
        .await;
    for id in ["r3", "r4"] {
        channel.event(redemption, redeemed(id, "same")).await;
    }
    for id in ["m3", "m4"] {
        channel
            .event("channel.chat.message", chat(id, "same"))
            .await;
    }
    channel.event(redemption, redeemed("r5", "late")).await;
    for _ in 0..5 {
        assert!(
            media.try_recv().is_ok(),
            "media sent before waiting for a chat ID"
        );
    }
    channel.engine.hub.disconnect(connection);
    channel.event(redemption, redeemed("r6", "")).await;
    let mut parents = Vec::new();
    let mut redemptions = Vec::new();
    for _ in 0..12 {
        let req = channel.next().await;
        if let Some(status) = req.body["status"].as_str() {
            assert_eq!(req.token, "Bearer host");
            let id = req
                .uri
                .query()
                .unwrap()
                .split('&')
                .find_map(|param| param.strip_prefix("id="))
                .unwrap();
            redemptions.push((id.to_owned(), status.to_owned()));
        } else {
            parents.push((
                req.body["message"].as_str().unwrap().to_owned(),
                req.body["reply_parent_message_id"]
                    .as_str()
                    .unwrap_or("")
                    .to_owned(),
            ));
        }
    }
    parents.sort();
    assert_eq!(
        parents,
        [
            ("text-", ""),
            ("text-first", "m1"),
            ("text-late", ""),
            ("text-same", ""),
            ("text-same", ""),
            ("text-second", "m2")
        ]
        .map(|(a, b)| (a.into(), b.into()))
    );
    redemptions.sort();
    assert_eq!(
        redemptions,
        [
            ("r1", "FULFILLED"),
            ("r2", "FULFILLED"),
            ("r3", "FULFILLED"),
            ("r4", "FULFILLED"),
            ("r5", "FULFILLED"),
            ("r6", "CANCELED")
        ]
        .map(|(a, b)| (a.into(), b.into()))
    );
    channel
        .event("channel.chat.message", chat("m5", "late"))
        .await;
    channel.event(redemption, redeemed("r5", "late")).await;
    assert!(channel.requests.try_recv().is_err());
}

#[tokio::test]
async fn chat_events_reply_to_the_matching_message_and_preserve_anonymity() {
    let mut channel = Channel::new(false, false).await;
    for kind in [
        "watchStreak",
        "bits",
        "raid",
        "follow",
        "giftSub",
        "subscribe",
        "resubscribe",
    ] {
        channel.engine.config.write().events.insert(
            kind.into(),
            EventReaction {
                enabled: true,
                response: response(ChatDelivery::Reply, kind),
                ..Default::default()
            },
        );
    }
    let mut streak = message("streak-msg", "viewer", "");
    streak["notice_type"] = json!("watch_streak");
    channel.event("channel.chat.notification", streak).await;
    let mut cheer = message("bits-msg", "viewer", "Cheer100 привет");
    cheer["cheer"] = json!({"bits":100});
    channel.event("channel.chat.message", cheer).await;
    channel
        .event(
            "channel.cheer",
            json!({"user_id":"viewer","user_name":"viewer","message":"привет","bits":100}),
        )
        .await;
    channel
        .event(
            "channel.cheer",
            json!({"is_anonymous":true,"bits":100,"message":"Cheer100"}),
        )
        .await;
    channel
        .event(
            "channel.follow",
            json!({"user_id":"viewer","user_name":"viewer"}),
        )
        .await;
    channel.event("channel.raid",json!({"from_broadcaster_user_id":"raider","from_broadcaster_user_name":"Raider","viewers":3})).await;
    for (kind, data, id) in [
        (
            "raid",
            json!({"user_id":"raider","viewer_count":3}),
            "raid-msg",
        ),
        ("sub", json!({"sub_tier":"1000"}), "sub-msg"),
        (
            "resub",
            json!({"sub_tier":"1000","cumulative_months":3}),
            "resub-msg",
        ),
        (
            "sub_gift",
            json!({"sub_tier":"1000","community_gift_id":"g","recipient_user_id":"recipient"}),
            "recipient-msg",
        ),
        (
            "community_sub_gift",
            json!({"sub_tier":"1000","total":2}),
            "gift-msg",
        ),
    ] {
        let mut notice = message(id, "viewer", "");
        notice["notice_type"] = json!(kind);
        notice[kind] = data;
        channel.event("channel.chat.notification", notice).await;
    }
    channel
        .event(
            "channel.subscribe",
            json!({"user_id":"viewer","tier":"1000"}),
        )
        .await;
    channel
        .event(
            "channel.subscription.message",
            json!({"user_id":"viewer","tier":"1000","cumulative_months":3,"message":{"text":""}}),
        )
        .await;
    channel
        .event(
            "channel.subscription.gift",
            json!({"user_id":"viewer","tier":"1000","total":2}),
        )
        .await;
    let mut results = Vec::new();
    for _ in 0..8 {
        let req = channel.next().await;
        results.push((
            req.body["message"].as_str().unwrap().to_owned(),
            req.body["reply_parent_message_id"]
                .as_str()
                .unwrap_or("")
                .to_owned(),
        ));
    }
    results.sort();
    assert_eq!(
        results,
        [
            ("bits", ""),
            ("bits", "bits-msg"),
            ("follow", ""),
            ("giftSub", "gift-msg"),
            ("raid", "raid-msg"),
            ("resubscribe", "resub-msg"),
            ("subscribe", "sub-msg"),
            ("watchStreak", "streak-msg")
        ]
        .map(|(a, b)| (a.into(), b.into()))
    );
}
