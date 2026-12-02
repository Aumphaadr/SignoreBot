use super::{Engine, Ids};
use crate::config::AnnouncementColor;
use crate::secrets::AccountKind;
use crate::twitch::{
    auth::ANNOUNCEMENTS_SCOPE,
    eventsub::{Deduper, ReplyKey},
    helix::HelixError,
};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Weak};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

pub(super) const REPLY_WAIT: Duration = Duration::from_secs(2);
const ORIGIN_TTL: Duration = Duration::from_secs(5);
const ANNOUNCEMENT_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Debug, Clone)]
pub enum ReplyTarget {
    Message(String),
    Event(ReplyKey),
}

pub(super) type ReplyMatch = watch::Receiver<Option<String>>;

pub(super) enum ChatSend {
    Complete(bool),
    Pending(oneshot::Receiver<bool>),
}

impl ChatSend {
    pub async fn confirmed(self) -> bool {
        match self {
            Self::Complete(sent) => sent,
            Self::Pending(receipt) => receipt.await.unwrap_or(false),
        }
    }
}

impl ReplyTarget {
    pub fn message(id: &str) -> Option<Self> {
        if id.is_empty() {
            None
        } else {
            Some(Self::Message(id.to_owned()))
        }
    }
}

struct Candidates {
    at: Instant,
    ids: HashSet<String>,
    waiting: Vec<watch::Sender<Option<String>>>,
    uncertain: bool,
}

#[derive(Default)]
struct Origins(HashMap<ReplyKey, Candidates>);

impl Origins {
    fn window(&mut self, key: ReplyKey) -> &mut Candidates {
        let now = Instant::now();
        self.0.retain(|_, group| {
            let ttl = if group.uncertain {
                ORIGIN_TTL
            } else {
                REPLY_WAIT
            };
            !group.waiting.is_empty() || now - group.at < ttl
        });
        self.0.entry(key).or_insert_with(|| Candidates {
            at: now,
            ids: HashSet::new(),
            waiting: vec![],
            uncertain: false,
        })
    }

    fn finish(&mut self, key: &ReplyKey) {
        let Some(mut group) = self.0.remove(key) else {
            return;
        };
        if group.waiting.len() == 1 && group.ids.len() == 1 {
            let _ = group.waiting[0].send(group.ids.into_iter().next());
        } else {
            // A late second half must not become the parent of the next identical action.
            group.waiting.clear();
            group.ids.clear();
            group.uncertain = true;
            group.at = Instant::now();
            self.0.insert(key.clone(), group);
        }
    }
}

struct Announcement {
    text: String,
    color: AnnouncementColor,
    result: oneshot::Sender<bool>,
}

/// A separate queue and set of candidates for each authorized sender/channel session.
pub(super) struct Outbox {
    pub ids: Ids,
    engine: Weak<Engine>,
    cancel: CancellationToken,
    announcements: mpsc::Sender<Announcement>,
    echoes: Mutex<VecDeque<(Instant, String)>>,
    origin_ids: Mutex<Deduper>,
    origins: Arc<Mutex<Origins>>,
}

impl Outbox {
    pub fn new(engine: &Arc<Engine>, ids: Ids) -> Arc<Self> {
        let (announcements, rx) = mpsc::channel(64);
        let outbox = Arc::new(Self {
            ids,
            engine: Arc::downgrade(engine),
            cancel: CancellationToken::new(),
            announcements,
            echoes: Mutex::new(VecDeque::new()),
            origin_ids: Mutex::new(Deduper::new()),
            origins: Arc::default(),
        });
        tokio::spawn(Self::run_announcements(
            Arc::downgrade(&outbox),
            outbox.cancel.clone(),
            rx,
        ));
        outbox
    }

    pub fn stop(&self) {
        self.cancel.cancel();
    }

    pub fn observe(&self, key: ReplyKey, id: &str) {
        if id.is_empty() || self.origin_ids.lock().is_dup(id) {
            return;
        }
        let mut origins = self.origins.lock();
        let group = origins.window(key);
        if !group.uncertain {
            group.ids.insert(id.to_owned());
        }
    }

    pub fn expect(&self, key: ReplyKey) -> ReplyMatch {
        let (tx, rx) = watch::channel(None);
        let mut origins = self.origins.lock();
        let group = origins.window(key.clone());
        if group.uncertain {
            return rx;
        }
        group.waiting.push(tx);
        if group.waiting.len() == 1 {
            let origins = Arc::clone(&self.origins);
            let cancel = self.cancel.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _ = cancel.cancelled() => (),
                    _ = tokio::time::sleep(REPLY_WAIT) => origins.lock().finish(&key),
                }
            });
        }
        rx
    }

    pub fn matched_reply(&self, mut parent: ReplyMatch, text: String) -> oneshot::Receiver<bool> {
        let engine = self.engine.clone();
        let ids = self.ids.clone();
        let cancel = self.cancel.clone();
        let (tx, rx) = oneshot::channel();
        tokio::spawn(async move {
            let send = async {
                let id = parent
                    .wait_for(Option::is_some)
                    .await
                    .ok()
                    .and_then(|v| v.clone());
                let Some(engine) = engine.upgrade() else {
                    return false;
                };
                engine.say_in(&ids, &text, id.as_deref()).await
            };
            tokio::select! { biased; _ = cancel.cancelled() => (), result = send => { let _ = tx.send(result); } }
        });
        rx
    }

    pub fn announce(&self, text: String, color: AnnouncementColor) -> oneshot::Receiver<bool> {
        let (result, rx) = oneshot::channel();
        if self
            .announcements
            .try_send(Announcement {
                text,
                color,
                result,
            })
            .is_err()
        {
            tracing::warn!(target: "signorebot::chat", "Очередь объявлений недоступна или заполнена");
        }
        rx
    }

    fn remember_announcement(&self, text: &str) -> Instant {
        let mut echoes = self.echoes.lock();
        let now = Instant::now();
        echoes.retain(|(at, _)| now - *at < Duration::from_secs(30));
        echoes.push_back((now, text.to_owned()));
        now
    }

    pub fn take_announcement(&self, text: &str) -> bool {
        let mut echoes = self.echoes.lock();
        echoes.retain(|(at, _)| at.elapsed() < Duration::from_secs(30));
        if let Some(i) = echoes.iter().position(|(_, sent)| sent == text) {
            echoes.remove(i);
            return true;
        }
        false
    }

    pub fn expects_announcement(&self, text: &str) -> bool {
        self.echoes
            .lock()
            .iter()
            .any(|(at, sent)| at.elapsed() < Duration::from_secs(30) && sent == text)
    }

    async fn run_announcements(
        outbox: Weak<Self>,
        cancel: CancellationToken,
        mut rx: mpsc::Receiver<Announcement>,
    ) {
        let mut next = Instant::now();
        while let Some(job) =
            tokio::select! { biased; _ = cancel.cancelled() => None, job = rx.recv() => job }
        {
            let Some(outbox) = outbox.upgrade() else {
                break;
            };
            let Some(engine) = outbox.engine.upgrade() else {
                break;
            };
            let send = async {
                for attempt in 0..2 {
                    tokio::time::sleep_until(next).await;
                    if !engine.auth.has_scope(AccountKind::Bot, ANNOUNCEMENTS_SCOPE) {
                        tracing::warn!(target: "signorebot::chat", "Для объявлений заново авторизуйте аккаунт отправителя");
                        return false;
                    }
                    let at = outbox.remember_announcement(&job.text);
                    let result = engine
                        .helix
                        .send_announcement(
                            &outbox.ids.broadcaster_id,
                            &outbox.ids.bot_id,
                            &job.text,
                            job.color,
                        )
                        .await;
                    next = Instant::now() + ANNOUNCEMENT_INTERVAL;
                    let Err(error) = result else {
                        tracing::info!(target: "signorebot::chat", "Объявление принято Twitch: {}", job.text);
                        return true;
                    };
                    if let HelixError::Http { status, .. } = &error {
                        if *status < 500 {
                            outbox.echoes.lock().retain(|(t, _)| *t != at);
                        }
                    }
                    match error {
                        HelixError::Http {
                            status: 429,
                            retry_after,
                            ..
                        } => {
                            next = Instant::now()
                                + ANNOUNCEMENT_INTERVAL
                                    .max(Duration::from_secs(retry_after.unwrap_or(2)));
                            if attempt == 0 {
                                continue;
                            }
                            tracing::warn!(target: "signorebot::chat", "Twitch ограничил частоту объявлений");
                        }
                        HelixError::Http { status: 403, .. } => {
                            tracing::warn!(target: "signorebot::chat", "Twitch отказал в объявлении. Проверьте права отправителя в канале")
                        }
                        error => {
                            tracing::warn!(target: "signorebot::chat", "Ошибка отправки объявления: {error}")
                        }
                    }
                    break;
                }
                false
            };
            tokio::select! { biased; _ = cancel.cancelled() => break, result = send => { let _ = job.result.send(result); } }
        }
    }
}
