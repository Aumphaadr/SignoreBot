//! Очередь shoutout: авто по первому действию пользователя, по рейдам, вручную.

use crate::config::RaidShoutoutMode;
use crate::twitch::eventsub::ShoutoutCreated;
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Notify;

pub(super) const CHANNEL_INTERVAL: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub enum ShoutoutSource {
    Message,
    Activity,
    Raid,
    Manual,
}

impl ShoutoutSource {
    pub fn label(self) -> &'static str {
        match self {
            ShoutoutSource::Message => "сообщение",
            ShoutoutSource::Activity => "действие",
            ShoutoutSource::Raid => "рейд",
            ShoutoutSource::Manual => "ручной запуск",
        }
    }
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct QueueItem {
    #[ts(type = "number")]
    pub id: u64,
    pub username: String,
    pub source: ShoutoutSource,
    pub attempts: u32,
    #[serde(skip)]
    #[ts(skip)]
    target_id: String,
    #[serde(skip)]
    #[ts(skip)]
    retry_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct DoneItem {
    pub username: String,
    pub sources: Vec<ShoutoutSource>,
}

#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct ShoutoutStatus {
    pub queue: Vec<QueueItem>,
    pub done: Vec<DoneItem>,
    /// Осталось до конца кулдауна, мс.
    #[ts(type = "number")]
    pub cooldown_remaining_ms: u64,
    pub processing: bool,
    #[ts(type = "number")]
    pub current_id: Option<u64>,
}

#[derive(Default)]
struct State {
    queue: Vec<QueueItem>,
    done: HashMap<String, HashSet<ShoutoutSource>>,
    next_id: u64,
    channel_id: Option<String>,
    connected: bool,
    cooldown_until: Option<DateTime<Utc>>,
    // До EventSub отсчитываем паузу от ответа 204 или от 429 без заголовков.
    local_success: Option<(String, DateTime<Utc>)>,
    limited_at: Option<DateTime<Utc>>,
    // Twitch присылает часовой срок по ID. Логин нужен для новых записей до их поиска в Helix.
    targets: HashMap<String, TargetCooldown>,
    processing: bool,
    current: Option<u64>,
}

struct TargetCooldown {
    login: String,
    until: DateTime<Utc>,
}

fn norm(username: &str) -> String {
    username.trim().trim_start_matches('@').to_lowercase()
}

impl State {
    fn postpone_until(&mut self, until: DateTime<Utc>) {
        self.cooldown_until = self.cooldown_until.max(Some(until));
    }

    fn next_allowed_at(&self) -> Option<DateTime<Utc>> {
        self.cooldown_until
            .max(self.local_success.as_ref().map(|(_, until)| *until))
            .max(self.limited_at.map(|at| at + CHANNEL_INTERVAL))
    }

    fn channel_limit(&mut self, now: DateTime<Utc>, after: Option<Duration>) {
        if let Some(after) = after {
            self.postpone_until(now + after);
        } else if self.cooldown_until.map_or(true, |until| until <= now) {
            self.limited_at = Some(now);
        }
    }

    fn scheduled(&self, now: DateTime<Utc>) -> Option<(&QueueItem, Duration)> {
        // FIFO среди доступных. Неясный 429 может отложить только своего получателя надолго.
        let item = self.queue.iter().min_by_key(|q| q.retry_at.unwrap_or(now).max(now))?;
        let until = self.next_allowed_at().max(item.retry_at).unwrap_or(now);
        Some((item, (until - now).to_std().unwrap_or_default()))
    }

    fn mark_done(done: &mut HashMap<String, HashSet<ShoutoutSource>>, login: &str, source: ShoutoutSource) {
        if source != ShoutoutSource::Manual {
            done.entry(norm(login)).or_default().insert(source);
        }
    }

    fn complete_target(&mut self, target_id: &str, login: &str) {
        let login = norm(login);
        self.queue.retain(|q| {
            let matches = if target_id.is_empty() || q.target_id.is_empty() {
                norm(&q.username) == login
            } else {
                q.target_id == target_id
            };
            if matches {
                Self::mark_done(&mut self.done, &q.username, q.source);
                if self.current == Some(q.id) { self.current = None; }
            }
            !matches
        });
        if self.queue.is_empty() { self.processing = false; }
    }
}

/// Результат отправки от исполнителя (Helix).
pub enum SendOutcome {
    Ok,
    /// Сетевая или серверная ошибка. Занимает одну попытку.
    Retry(Duration),
    ChannelLimit(Option<Duration>),
    UnknownLimit(Option<Duration>),
    /// Не повторять.
    Fail,
    /// Twitch уже считает шатаут сделанным (например, модератор сделал его
    /// вручную) — снимаем из очереди как выполненный, без кулдауна.
    AlreadyDone,
}

#[derive(Clone)]
pub struct ShoutoutQueue {
    state: Arc<Mutex<State>>,
    notify: Arc<Notify>,
}

impl Default for ShoutoutQueue {
    fn default() -> Self {
        Self::new()
    }
}

impl ShoutoutQueue {
    pub fn new() -> Self {
        Self { state: Arc::new(Mutex::new(State { next_id: 1, ..Default::default() })), notify: Arc::new(Notify::new()) }
    }

    pub fn notify_handle(&self) -> Arc<Notify> {
        Arc::clone(&self.notify)
    }

    pub fn status(&self) -> ShoutoutStatus {
        let s = self.state.lock();
        let now = Utc::now();
        let mut done: Vec<DoneItem> = s
            .done
            .iter()
            .map(|(u, src)| {
                let mut v: Vec<_> = src.iter().copied().collect();
                v.sort_by_key(|x| *x as u8);
                DoneItem { username: u.clone(), sources: v }
            })
            .collect();
        done.sort_by(|a, b| a.username.cmp(&b.username));
        let mut queue = s.queue.clone();
        queue.sort_by_key(|q| q.retry_at.unwrap_or(now).max(now));
        let next_at = s.next_allowed_at().max(queue.first().and_then(|q| q.retry_at)).unwrap_or(now);
        ShoutoutStatus {
            queue,
            done,
            cooldown_remaining_ms: (next_at - now).num_milliseconds().max(0) as u64,
            processing: s.processing,
            current_id: s.current,
        }
    }

    pub(crate) fn set_channel(&self, id: Option<&str>) {
        let mut s = self.state.lock();
        if let Some(id) = id {
            if s.channel_id.as_deref().is_some_and(|old| old != id) {
                *s = State { next_id: s.next_id, ..Default::default() };
            }
            s.channel_id = Some(id.to_owned());
        }
        s.connected = id.is_some();
        s.current = None;
        s.processing = false;
        self.notify.notify_one();
    }

    /// Подтверждение Twitch приходит и для /shoutout стримера или модератора.
    pub(crate) fn observe(&self, event: &ShoutoutCreated, cooldown: Duration) -> bool {
        let mut s = self.state.lock();
        let now = Utc::now();
        let target = &event.to_broadcaster_user_id;
        let login = norm(&event.to_broadcaster_user_login);
        if !s.connected
            || s.channel_id.as_deref() != Some(&event.broadcaster_user_id)
            || target.is_empty() || login.is_empty()
            || event.target_cooldown_ends_at <= now
            || event.cooldown_ends_at < event.started_at
            || event.target_cooldown_ends_at < event.cooldown_ends_at
        {
            return false;
        }
        s.targets.retain(|_, t| t.until > now);
        if s.targets.get(target).is_some_and(|t| t.until >= event.target_cooldown_ends_at) {
            return false;
        }
        s.targets.insert(target.clone(), TargetCooldown { login: login.clone(), until: event.target_cooldown_ends_at });
        s.postpone_until(event.cooldown_ends_at);
        if s.limited_at.is_some_and(|at| event.cooldown_ends_at >= at) {
            s.limited_at = None;
        }
        if event.moderator_user_id == event.broadcaster_user_id {
            let acknowledged = s.local_success.as_ref().is_some_and(|(id, _)| id == target);
            let sending = s.queue.iter().any(|q| Some(q.id) == s.current && q.target_id == *target);
            if acknowledged || sending {
                s.postpone_until(event.started_at + cooldown);
            }
            if acknowledged { s.local_success = None; }
        }
        s.complete_target(target, &login);
        tracing::info!(target: "signorebot::shoutout", "Twitch подтвердил шатаут для {login} от {}. Следующий шатаут канала с {}", event.moderator_user_login, event.cooldown_ends_at);
        self.notify.notify_one();
        true
    }

    fn push(&self, s: &mut State, username: &str, source: ShoutoutSource) -> Result<(), String> {
        let login = norm(username);
        let now = Utc::now();
        if let Some(t) = s.targets.values().find(|t| t.login == login && t.until > now) {
            if source == ShoutoutSource::Manual {
                let minutes = (t.until - now).num_seconds() / 60 + 1;
                return Err(format!("{username} уже получил шатаут. Повторить можно через {minutes} мин."));
            }
            State::mark_done(&mut s.done, &login, source);
            return Ok(());
        }
        let id = s.next_id;
        s.next_id += 1;
        s.queue.push(QueueItem {
            id, username: username.trim().trim_start_matches('@').to_string(), source,
            attempts: 0, target_id: String::new(), retry_at: None,
        });
        let pos = s.queue.len();
        tracing::info!(target: "signorebot::shoutout", "{username} добавлен в очередь шатаутов ({}, позиция {pos})", source.label());
        self.notify.notify_one();
        Ok(())
    }

    /// Авто-shoutout по сообщению: только из списка и только раз за сессию.
    pub fn enqueue_message(&self, username: &str, auto_list: &[String]) -> bool {
        self.enqueue_auto(username, auto_list, ShoutoutSource::Message)
    }

    /// Подписка, награда и другие действия делят с сообщениями один авто-шатаут.
    pub fn enqueue_activity(&self, username: &str, auto_list: &[String]) -> bool {
        self.enqueue_auto(username, auto_list, ShoutoutSource::Activity)
    }

    fn enqueue_auto(&self, username: &str, auto_list: &[String], source: ShoutoutSource) -> bool {
        let lower = norm(username);
        if lower.is_empty() || !auto_list.contains(&lower) {
            return false;
        }
        let mut s = self.state.lock();
        if s.done.contains_key(&lower) || s.queue.iter().any(|q| norm(&q.username) == lower && q.source != ShoutoutSource::Manual) {
            return false;
        }
        self.push(&mut s, username, source).is_ok()
    }

    pub fn enqueue_raid(&self, username: &str, mode: RaidShoutoutMode, auto_list: &[String]) -> bool {
        let lower = norm(username);
        if lower.is_empty() {
            return false;
        }
        let listed = auto_list.contains(&lower);
        let allowed = match mode {
            RaidShoutoutMode::None => false,
            RaidShoutoutMode::Listed => listed,
            RaidShoutoutMode::Unlisted => !listed,
            RaidShoutoutMode::All => true,
        };
        if !allowed {
            if mode != RaidShoutoutMode::None {
                tracing::info!(target: "signorebot::shoutout", "Шатаут рейдеру {username} пропущен (режим {mode:?})");
            }
            return false;
        }
        let mut s = self.state.lock();
        if s.done.get(&lower).is_some_and(|d| d.contains(&ShoutoutSource::Raid))
            || s.queue.iter().any(|q| norm(&q.username) == lower && q.source == ShoutoutSource::Raid) {
            return false;
        }
        self.push(&mut s, username, ShoutoutSource::Raid).is_ok()
    }

    /// Ручной: отказ, если уже в очереди (любой источник).
    pub fn enqueue_manual(&self, username: &str) -> Result<(), String> {
        let lower = norm(username);
        if lower.is_empty() {
            return Err("Укажите имя пользователя".into());
        }
        let mut s = self.state.lock();
        if s.queue.iter().any(|q| norm(&q.username) == lower) {
            return Err(format!("{username} уже находится в очереди шатаутов"));
        }
        self.push(&mut s, username, ShoutoutSource::Manual)
    }

    pub fn remove(&self, id: u64) -> Result<QueueItem, String> {
        let mut s = self.state.lock();
        if s.current == Some(id) {
            return Err("Этот shoutout уже отправляется в Twitch, его нельзя отменить".into());
        }
        let Some(idx) = s.queue.iter().position(|q| q.id == id) else {
            return Err("Запись в очереди не найдена".into());
        };
        let item = s.queue.remove(idx);
        self.notify.notify_one();
        tracing::info!(target: "signorebot::shoutout", "{} ({}) удалён из очереди", item.username, item.source.label());
        Ok(item)
    }

    pub fn reset_done(&self) {
        self.state.lock().done.clear();
        tracing::info!(target: "signorebot::shoutout", "Список выполненных шатаутов сброшен");
    }

    /// Вернуть следующий элемент и время ожидания до него (из-за кулдауна).
    pub fn next_ready(&self) -> Option<(QueueItem, Duration)> {
        let mut s = self.state.lock();
        s.processing = !s.queue.is_empty();
        s.scheduled(Utc::now()).map(|(item, wait)| (item.clone(), wait))
    }

    pub fn begin(&self, id: u64) -> bool {
        let mut s = self.state.lock();
        let ready = s.scheduled(Utc::now()).is_some_and(|(q, wait)| q.id == id && wait.is_zero());
        if s.current.is_some() || !ready {
            return false;
        }
        s.current = Some(id);
        true
    }

    /// Пока Helix искал ID, модератор мог выполнить этот или другой шатаут.
    pub(crate) fn prepare_send(&self, id: u64, channel: &str, target: &str) -> bool {
        let mut s = self.state.lock();
        if s.current != Some(id) || !s.connected || s.channel_id.as_deref() != Some(channel) { return false; }
        let now = Utc::now();
        let Some(item) = s.queue.iter_mut().find(|q| q.id == id) else { return false };
        item.target_id = target.to_owned();
        let login = item.username.clone();
        if s.targets.get(target).is_some_and(|t| t.until > now) {
            s.complete_target(target, &login);
            return false;
        }
        if !s.scheduled(now).is_some_and(|(q, wait)| q.id == id && wait.is_zero()) {
            s.current = None;
            return false;
        }
        true
    }

    pub fn finish(&self, id: u64, outcome: SendOutcome, cooldown: Duration) {
        let mut s = self.state.lock();
        if s.current != Some(id) { return; }
        s.current = None;
        let Some(idx) = s.queue.iter().position(|q| q.id == id) else { return };
        match outcome {
            SendOutcome::Ok | SendOutcome::AlreadyDone => {
                let item = s.queue[idx].clone();
                s.complete_target(&item.target_id, &item.username);
                if matches!(outcome, SendOutcome::Ok) {
                    s.local_success = Some((item.target_id, Utc::now() + cooldown));
                }
                tracing::info!(target: "signorebot::shoutout", "Шатаут для {} засчитан. В очереди: {}", item.username, s.queue.len());
            }
            SendOutcome::ChannelLimit(after) => s.channel_limit(Utc::now(), after),
            SendOutcome::UnknownLimit(after) => {
                // Сохраняем получателя и даём другим пройти после общей паузы.
                let now = Utc::now();
                let mut item = s.queue.remove(idx);
                item.retry_at = after.map(|d| now + d);
                s.queue.push(item);
                s.channel_limit(now, after.map(|d| d.min(CHANNEL_INTERVAL)));
            }
            SendOutcome::Retry(after) => {
                let item = &mut s.queue[idx];
                item.attempts += 1;
                if item.attempts >= 3 {
                    let item = s.queue.remove(idx);
                    tracing::warn!(target: "signorebot::shoutout", "Шатаут для {} удалён из очереди после 3 неудач", item.username);
                } else {
                    tracing::warn!(target: "signorebot::shoutout", "Шатаут для {} не удался, повтор через {} с", item.username, after.as_secs());
                    s.postpone_until(Utc::now() + after);
                }
            }
            SendOutcome::Fail => {
                let item = s.queue.remove(idx);
                tracing::warn!(target: "signorebot::shoutout", "Шатаут для {} отменён (неустранимая ошибка)", item.username);
            }
        }
        s.processing = !s.queue.is_empty();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_rules() {
        let q = ShoutoutQueue::new();
        let list = vec!["alice".to_string()];
        assert!(!q.enqueue_message("Bob", &list));
        assert!(q.enqueue_message("Alice", &list));
        assert!(!q.enqueue_message("alice", &list)); // уже в очереди
        let (item, wait) = q.next_ready().unwrap();
        assert_eq!(wait, Duration::ZERO);
        assert!(q.begin(item.id));
        q.finish(item.id, SendOutcome::Ok, Duration::from_secs(125));
        assert!(!q.enqueue_message("Alice", &list)); // уже выполнено
        assert!(q.status().cooldown_remaining_ms > 100_000);
        assert_eq!(q.status().done[0].sources, vec![ShoutoutSource::Message]);
        // рейд после сообщения — разрешён
        assert!(q.enqueue_raid("alice", RaidShoutoutMode::All, &list));
        // а сообщение после рейда — нет
        q.reset_done();
        assert!(!q.enqueue_message("alice", &list)); // в очереди как raid
    }

    #[test]
    fn raid_modes_and_manual() {
        let q = ShoutoutQueue::new();
        let list = vec!["alice".to_string()];
        assert!(!q.enqueue_raid("alice", RaidShoutoutMode::None, &list));
        assert!(!q.enqueue_raid("bob", RaidShoutoutMode::Listed, &list));
        assert!(q.enqueue_raid("bob", RaidShoutoutMode::Unlisted, &list));
        assert!(q.enqueue_manual("bob").is_err());
        assert!(q.enqueue_manual("carol").is_ok());
        let id = q.status().queue[1].id;
        assert!(q.remove(id).is_ok());
        assert!(q.remove(999).is_err());
        let (item, _) = q.next_ready().unwrap();
        q.begin(item.id);
        assert!(q.remove(item.id).is_err());
        q.finish(item.id, SendOutcome::Retry(Duration::ZERO), Duration::ZERO);
        assert_eq!(q.status().queue[0].attempts, 1);
        assert!(q.begin(item.id));
        q.finish(item.id, SendOutcome::Fail, Duration::ZERO);
        assert!(q.status().queue.is_empty());
    }

    #[test]
    fn manual_by_moderator_does_not_block_queue() {
        // Улов владельца: пользователь из auto-списка стоял в очереди, модератор
        // отшатаутил его вручную → Twitch отвечал «уже в течение часа», старый
        // бот крутил ретраи и очередь вставала до конца стрима.
        let q = ShoutoutQueue::new();
        let list = vec!["alice".to_string(), "bob".to_string()];
        assert!(q.enqueue_message("alice", &list));
        assert!(q.enqueue_message("bob", &list));
        let (a, _) = q.next_ready().unwrap();
        q.begin(a.id);
        q.finish(a.id, SendOutcome::AlreadyDone, Duration::from_secs(125));
        // alice считается выполненной, кулдауна нет, bob — следующий сразу
        assert!(q.status().done.iter().any(|d| d.username == "alice"));
        assert_eq!(q.status().cooldown_remaining_ms, 0);
        let (b, wait) = q.next_ready().unwrap();
        assert_eq!(b.username, "bob");
        assert_eq!(wait, Duration::ZERO);
        assert!(!q.enqueue_message("alice", &list));
    }

    fn confirmed(target: &str, moderator: &str, seconds_ago: i64) -> ShoutoutCreated {
        let started_at = Utc::now() - chrono::TimeDelta::seconds(seconds_ago);
        ShoutoutCreated {
            broadcaster_user_id: "host".into(), moderator_user_id: moderator.into(), moderator_user_login: moderator.into(),
            to_broadcaster_user_id: format!("id-{target}"), to_broadcaster_user_login: target.into(), started_at,
            cooldown_ends_at: started_at + CHANNEL_INTERVAL, target_cooldown_ends_at: started_at + Duration::from_secs(3600),
        }
    }

    #[test]
    fn helix_and_eventsub_confirm_one_send_in_either_order() {
        for event_first in [true, false] {
            let q = ShoutoutQueue::new();
            q.set_channel(Some("host"));
            q.enqueue_message("Alice", &["alice".into()]);
            q.enqueue_manual("bob").unwrap();
            let (item, _) = q.next_ready().unwrap();
            assert!(q.begin(item.id));
            assert!(q.prepare_send(item.id, "host", "id-alice"));
            let ev = confirmed("alice", "host", 10);
            let cooldown = Duration::from_secs(150);
            if event_first { assert!(q.observe(&ev, cooldown)); }
            q.finish(item.id, SendOutcome::Ok, cooldown);
            if !event_first { assert!(q.observe(&ev, cooldown)); }
            assert!(!q.observe(&ev, cooldown));
            let st = q.status();
            assert_eq!(st.queue.len(), 1);
            assert_eq!(st.queue[0].username, "bob");
            assert_eq!(st.done.len(), 1);
            assert_eq!(st.done[0].sources, [ShoutoutSource::Message]);
            assert!((135_000..=140_000).contains(&st.cooldown_remaining_ms));
        }
    }

    #[test]
    fn repeated_channel_limits_keep_the_head_and_use_the_event_deadline_when_it_arrives() {
        let q = ShoutoutQueue::new();
        q.set_channel(Some("host"));
        q.enqueue_manual("alice").unwrap();
        q.enqueue_manual("bob").unwrap();
        let id = q.status().queue[0].id;
        for _ in 0..4 {
            assert!(q.begin(id));
            q.finish(id, SendOutcome::ChannelLimit(None), Duration::ZERO);
            let (item, wait) = q.next_ready().unwrap();
            assert_eq!(item.id, id);
            assert_eq!(item.attempts, 0);
            assert!(wait <= CHANNEL_INTERVAL && wait > Duration::from_secs(115));
            assert!(!q.begin(id));
            // Переносим момент отказа за пределы двухминутного окна.
            q.state.lock().limited_at = Some(Utc::now() - CHANNEL_INTERVAL);
        }
        assert!(q.begin(id));
        q.finish(id, SendOutcome::ChannelLimit(None), Duration::ZERO);
        assert!(q.observe(&confirmed("outsider", "mod", 110), Duration::ZERO));
        assert!((5_000..=10_000).contains(&q.status().cooldown_remaining_ms));
        assert_eq!(q.status().queue.len(), 2);
    }

    #[test]
    fn an_unknown_hour_long_limit_defers_only_that_guest_and_keeps_the_others_in_order() {
        let q = ShoutoutQueue::new();
        for guest in ["alice", "bob", "carol"] { q.enqueue_manual(guest).unwrap(); }
        let id = q.status().queue[0].id;
        assert!(q.begin(id));
        q.finish(id, SendOutcome::UnknownLimit(Some(Duration::from_secs(3600))), Duration::ZERO);
        let st = q.status();
        assert_eq!(st.queue.iter().map(|q| q.username.as_str()).collect::<Vec<_>>(), ["bob", "carol", "alice"]);
        assert!(st.queue.iter().all(|q| q.attempts == 0));
        assert!(st.done.is_empty());
        let mut s = q.state.lock();
        let after_channel_wait = Utc::now() + CHANNEL_INTERVAL;
        let (next, wait) = s.scheduled(after_channel_wait).unwrap();
        assert_eq!((next.username.as_str(), wait), ("bob", Duration::ZERO));
        s.queue.retain(|q| q.id == id);
        assert!(s.scheduled(after_channel_wait).unwrap().1 > Duration::from_secs(3400));
    }
}
