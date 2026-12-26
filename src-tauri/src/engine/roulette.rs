//! Один последовательный показ на источник. UI и Browser Source только рисуют
//! общий снимок. Исход определяется один раз перед отправкой команды start.
use super::{ActionCtx, Changed, Engine, PendingRedemption};
use crate::config::{new_id, store::write_atomic, Reward, Roulette};
use crate::overlay::hub::SpinEvent;
use crate::secrets::AccountKind;
use parking_lot::Mutex;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct Spin {
    pub id: String,
    pub roulette: Roulette,
    pub source: String,
    pub viewer: String,
    pub phase: String,
    pub winner: Option<String>,
    #[ts(type = "number")]
    pub at: i64,
    pub elapsed_ms: u32,
}
#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct RouletteStatus {
    pub queue: Vec<Spin>,
    pub history: Vec<Spin>,
    pub issue: String,
}

#[derive(Default, Serialize, Deserialize)]
struct Journal {
    history: VecDeque<Spin>,
    redemptions: VecDeque<String>,
}
#[derive(Clone)]
struct Purchase {
    reward: Reward,
    channel: String,
    redemption: String,
    ctx: ActionCtx,
}
struct Job {
    spin: Spin,
    path: String,
    stop: CancellationToken,
    purchase: Option<Purchase>,
    start: Option<Instant>,
}
#[derive(Default)]
struct State {
    jobs: Vec<Job>,
    closed: VecDeque<(String, bool)>,
    journal: Journal,
    issue: String,
}
pub struct Controller {
    engine: Weak<Engine>,
    state: Mutex<State>,
    file: PathBuf,
}

fn slot(r: &Roulette, ticket: u64) -> Option<String> {
    let mut end = 0;
    for c in r.cells.iter().filter(|c| c.enabled) {
        end += if r.equal { 1 } else { u64::from(c.weight) };
        if ticket < end {
            return Some(c.id.clone());
        }
    }
    None
}
fn draw(r: &Roulette) -> String {
    let total: u64 = r
        .cells
        .iter()
        .filter(|c| c.enabled)
        .map(|c| if r.equal { 1 } else { u64::from(c.weight) })
        .sum();
    slot(r, rand::thread_rng().gen_range(0..total)).expect("проверены ячейки")
}

impl Controller {
    pub(super) fn new(engine: Weak<Engine>, file: PathBuf) -> Self {
        let journal = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            engine,
            state: Mutex::new(State {
                journal,
                ..State::default()
            }),
            file,
        }
    }
    fn save(&self, journal: &Journal) -> Result<(), String> {
        let bytes = serde_json::to_vec(journal).map_err(|e| e.to_string())?;
        write_atomic(&self.file, &bytes)
            .map_err(|e| format!("Не удалось записать историю рулеток. {e}"))
    }
    pub fn status(&self) -> RouletteStatus {
        let s = self.state.lock();
        RouletteStatus {
            queue: s
                .jobs
                .iter()
                .map(|j| {
                    let mut spin = j.spin.clone();
                    // При повторе исход уже известен. Панель начинает вращение
                    // только вместе с OBS, после задержки и подготовки файлов.
                    if j.start.is_none() {
                        spin.winner = None;
                    }
                    spin.elapsed_ms = j
                        .start
                        .map(|t| t.elapsed().as_millis() as u32)
                        .unwrap_or_default();
                    spin
                })
                .collect(),
            // На диск результат пишется до старта, в истории открывается
            // только при остановке ленты или потере связи.
            history: s
                .journal
                .history
                .iter()
                .filter(|h| h.phase == "shown" || !s.jobs.iter().any(|j| j.spin.id == h.id))
                .cloned()
                .collect(),
            issue: s.issue.clone(),
        }
    }
    pub fn uses(&self, name: &str) -> bool {
        self.state
            .lock()
            .jobs
            .iter()
            .any(|j| j.spin.roulette.media().any(|f| f == name))
    }
    /// Очистка медиатеки должна сохранить и файлы для повтора старых запусков.
    pub fn referenced_media(&self) -> HashSet<String> {
        let s = self.state.lock();
        s.jobs
            .iter()
            .map(|job| &job.spin)
            .chain(s.journal.history.iter())
            .flat_map(|spin| spin.roulette.media())
            .map(str::to_owned)
            .collect()
    }

    pub fn rename_history_media(&self, old: &str, new: &str) {
        let mut s = self.state.lock();
        let mut changes = 0;
        for spin in &mut s.journal.history {
            changes += spin.roulette.rename_media(old, new);
        }
        if changes > 0 {
            if let Err(err) = self.save(&s.journal) {
                tracing::warn!(target: "signorebot::roulette", "{err}");
                s.issue = err;
            }
        }
    }

    pub fn launch(&self, r: Roulette, test: bool) -> Result<(), String> {
        self.enqueue(r, if test { "test" } else { "manual" }, None, None)
    }
    pub fn replay(&self, id: &str) -> Result<(), String> {
        let old = self
            .state
            .lock()
            .journal
            .history
            .iter()
            .find(|h| h.id == id)
            .cloned()
            .ok_or("Запуск уже удалён из истории.")?;
        let e = self.engine.upgrade().ok_or("Бот остановлен.")?;
        let mut r = old.roulette;
        if let Some(current) = e.config.read().roulettes.iter().find(|c| c.id == r.id) {
            r.overlay_id.clone_from(&current.overlay_id);
        }
        self.enqueue(
            r,
            "replay",
            Some(old.winner.ok_or("Нет результата.")?),
            None,
        )
    }
    fn enqueue(
        &self,
        mut r: Roulette,
        source: &str,
        winner: Option<String>,
        purchase: Option<Purchase>,
    ) -> Result<(), String> {
        let e = self.engine.upgrade().ok_or("Бот остановлен.")?;
        r.normalize();
        r.check()?;
        let path = e
            .config
            .read()
            .overlay_by_id(&r.overlay_id)
            .map(|o| o.path.clone())
            .ok_or("Выберите оверлей для рулетки.")?;
        if !e.hub.is_connected(&path) {
            return Err("Источник отключён. Откройте сцену с этим оверлеем в OBS.".into());
        }
        let mut s = self.state.lock();
        let count = s
            .jobs
            .iter()
            .filter(|j| j.spin.roulette.overlay_id == r.overlay_id)
            .count();
        if count >= 6 {
            return Err("В очереди оверлея уже пять запусков.".into());
        }
        let target = r.overlay_id.clone();
        s.issue.clear();
        let spin = Spin {
            id: new_id("spin"),
            roulette: r,
            source: source.into(),
            viewer: purchase
                .as_ref()
                .map(|p| p.ctx.author.clone())
                .unwrap_or_default(),
            phase: "waiting".into(),
            winner,
            at: chrono::Utc::now().timestamp_millis(),
            elapsed_ms: 0,
        };
        s.jobs.push(Job {
            spin,
            path,
            stop: CancellationToken::new(),
            purchase,
            start: None,
        });
        drop(s);
        e.changed(Changed::Roulette);
        if count == 0 {
            tokio::spawn(async move {
                Self::drive(e, target).await;
            });
        }
        Ok(())
    }
    pub fn cancel(&self, id: &str) {
        self.stop_where(|j| j.spin.id == id);
    }
    pub fn clear(&self, path: Option<&str>, all: bool) {
        self.stop_where(|j| {
            path.map_or(true, |p| p == j.path) && (all || j.spin.phase == "waiting")
        });
    }
    fn stop_where(&self, f: impl Fn(&Job) -> bool) {
        let Some(e) = self.engine.upgrade() else {
            return;
        };
        let mut s = self.state.lock();
        for j in &s.jobs {
            if f(j) {
                j.stop.cancel();
            }
        }
        // Головной запуск снимает сам обработчик. Ожидающие освобождают место сразу.
        let mut first = HashSet::new();
        s.jobs.retain(|j| {
            if first.insert(j.spin.roulette.overlay_id.clone()) || !j.stop.is_cancelled() {
                return true;
            }
            if let Some(p) = j.purchase.clone() {
                Self::settle(&e, p, Delivery::Failed("Снято из очереди.".into()));
            }
            false
        });
        drop(s);
        e.changed(Changed::Roulette);
    }
    pub(super) fn closed(&self, id: &str, canceled: bool) {
        let mut s = self.state.lock();
        s.closed.push_front((id.into(), canceled));
        s.closed.truncate(500);
        drop(s);
        if canceled {
            self.stop_where(|j| j.purchase.as_ref().is_some_and(|p| p.redemption == id));
        }
    }
    pub(super) fn redeem(&self, reward: &Reward, id: &str, ctx: &ActionCtx) {
        let Some(e) = self.engine.upgrade() else {
            return;
        };
        let channel = e.ids().map(|v| v.broadcaster_id).unwrap_or_default();
        let key = format!("{channel}/{id}");
        let mut s = self.state.lock();
        if s.journal.redemptions.contains(&key) || s.closed.iter().any(|(i, c)| i == id && *c) {
            return;
        }
        s.journal.redemptions.push_front(key);
        s.journal.redemptions.truncate(500);
        let saved = self.save(&s.journal);
        drop(s);
        let p = Purchase {
            reward: reward.clone(),
            channel,
            redemption: id.into(),
            ctx: ctx.clone(),
        };
        let r = e
            .config
            .read()
            .roulettes
            .iter()
            .find(|r| r.id == reward.roulette_id)
            .cloned();
        let res = saved
            .and_then(|_| r.ok_or("Рулетка удалена.".into()))
            .and_then(|r| self.enqueue(r, "reward", None, Some(p.clone())));
        if let Err(why) = res {
            Self::settle(&e, p, Delivery::Failed(why));
        }
    }

    async fn drive(e: Arc<Engine>, target: String) {
        loop {
            let (mut spin, path, stop) = {
                let mut s = e.roulette.state.lock();
                let Some(j) = s
                    .jobs
                    .iter_mut()
                    .find(|j| j.spin.roulette.overlay_id == target)
                else {
                    return;
                };
                j.spin.phase = "preparing".into();
                (j.spin.clone(), j.path.clone(), j.stop.clone())
            };
            e.changed(Changed::Roulette);
            let result = Self::show(&e, &mut spin, &path, &stop).await;
            e.hub.send_to_path_opt(
                &path,
                &json!({"command":"rouletteStop","id":spin.id}).to_string(),
                false,
            );
            let mut s = e.roulette.state.lock();
            let index = s.jobs.iter().position(|j| j.spin.id == spin.id).unwrap();
            let job = s.jobs.remove(index);
            if let Delivery::Failed(ref why) | Delivery::Uncertain(ref why) = result {
                tracing::warn!(target:"signorebot::roulette","«{}»: {why}",spin.roulette.name);
                s.issue = format!("{} · {why}", spin.roulette.name);
            }
            let more = s.jobs.iter().any(|j| j.spin.roulette.overlay_id == target);
            drop(s);
            if let Some(p) = job.purchase {
                Self::settle(&e, p, result);
            }
            e.changed(Changed::Roulette);
            if !more {
                return;
            }
        }
    }
    fn publish(e: &Engine, spin: &Spin, start: Instant) -> Result<(), String> {
        let mut s = e.roulette.state.lock();
        let job = s.jobs.iter_mut().find(|j| j.spin.id == spin.id).unwrap();
        job.spin = spin.clone();
        job.start = Some(start);
        if matches!(spin.source.as_str(), "manual" | "reward") {
            let mut saved = spin.clone();
            if saved.phase == "playing" {
                saved.phase = "uncertain".into();
            }
            s.journal.history.retain(|x| x.id != spin.id);
            s.journal.history.push_front(saved);
            let oldest = if s.journal.history.len() > 20 {
                s.journal.history.pop_back()
            } else {
                None
            };
            if let Err(err) = e.roulette.save(&s.journal) {
                if spin.phase == "playing" {
                    // Запуск не уйдёт в эфир. Не оставляем в истории
                    // результат, за который ещё можно вернуть баллы.
                    s.journal.history.pop_front();
                    s.journal.history.extend(oldest);
                }
                return Err(err);
            }
        }
        drop(s);
        e.changed(Changed::Roulette);
        Ok(())
    }
    async fn show(e: &Engine, spin: &mut Spin, path: &str, stop: &CancellationToken) -> Delivery {
        tokio::select! {
            _=stop.cancelled()=>return Delivery::Failed("Запуск отменён.".into()),
            _=tokio::time::sleep(Duration::from_secs(spin.roulette.delay.into()))=>{}
        }
        if !e
            .config
            .read()
            .overlay_by_id(&spin.roulette.overlay_id)
            .is_some_and(|o| o.path == path)
        {
            return Delivery::Failed("Оверлей изменён или удалён.".into());
        }
        let mut rx = e.hub.spins.subscribe();
        let mut clients: HashSet<_> = e.hub.clients_at(path).into_iter().collect();
        if clients.is_empty() {
            return Delivery::Failed("Источник отключён.".into());
        }
        let prepare = json!({
            "command": "roulettePrepare",
            "id": spin.id,
            "roulette": spin.roulette,
            "source": spin.source
        })
        .to_string();
        for &client in &clients {
            e.hub.send_spin(client, &prepare);
        }
        // Зеркало может показать результат раньше основного источника.
        // При смене источника подтверждения повторно не приходят.
        #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
        enum Progress {
            Playing,
            Shown,
            Finished,
        }
        let mut ready = HashMap::new();
        let mut leader = None;
        let mut start = None::<Instant>;
        let mut shown = false;
        let mut deadline = tokio::time::Instant::now() + Duration::from_secs(8);
        let reason = loop {
            let event = tokio::select! {
                biased;
                _=stop.cancelled()=>break "Показ остановлен.",
                _=tokio::time::sleep_until(deadline)=>break "Источник не подтвердил показ. Проверьте подключение и обновите источник OBS.",
                event=rx.recv()=>event,
            };
            let Ok((client, event)) = event else {
                break "Потеряно подтверждение оверлея.";
            };
            match event {
                SpinEvent::Connected => {
                    if e.hub.clients_at(path).contains(&client) && clients.insert(client) {
                        e.hub.send_spin(client, &prepare);
                    }
                }
                SpinEvent::Disconnected => {
                    clients.remove(&client);
                    ready.remove(&client);
                }
                SpinEvent::Ack { id, phase } if id == spin.id && clients.contains(&client) => {
                    match phase.as_str() {
                        "error" => {
                            clients.remove(&client);
                            ready.remove(&client);
                            if clients.is_empty() {
                                break "Не удалось подготовить ячейки. Проверьте картинки, шрифты и размеры источника.";
                            }
                        }
                        "ready" if !ready.contains_key(&client) => {
                            if start.is_none() {
                                if spin.winner.is_none() {
                                    spin.winner = Some(draw(&spin.roulette));
                                }
                                spin.phase = "playing".into();
                                let now = Instant::now();
                                if let Err(err) = Self::publish(e, spin, now) {
                                    return Delivery::Failed(err);
                                }
                                start = Some(now);
                                deadline = tokio::time::Instant::now()
                                    + Duration::from_millis(spin.roulette.playback_ms())
                                    + Duration::from_secs(5);
                            }
                            let primary = leader.is_none();
                            let elapsed = start.unwrap().elapsed().as_millis() as u32;
                            let message = json!({
                                "command": "rouletteStart",
                                "id": id,
                                "winner": spin.winner,
                                "elapsedMs": elapsed,
                                "sound": primary
                            })
                            .to_string();
                            if e.hub.send_spin(client, &message) {
                                ready.insert(client, Progress::Playing);
                            }
                        }
                        "shown" if ready.get(&client) == Some(&Progress::Playing) => {
                            ready.insert(client, Progress::Shown);
                        }
                        "finished" if ready.get(&client) == Some(&Progress::Shown) => {
                            ready.insert(client, Progress::Finished);
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
            if !leader.is_some_and(|id| ready.contains_key(&id)) {
                leader = ready
                    .iter()
                    .max_by_key(|(_, phase)| **phase)
                    .map(|(&id, _)| id);
            }
            if let Some(&phase) = leader.and_then(|id| ready.get(&id)) {
                if phase >= Progress::Shown && !shown {
                    shown = true;
                    spin.phase = "shown".into();
                    if let Err(err) = Self::publish(e, spin, start.unwrap()) {
                        tracing::warn!("{err}");
                    }
                }
                if phase == Progress::Finished {
                    return Delivery::Shown;
                }
            }
        };
        if shown {
            Delivery::Shown
        } else if start.is_some() {
            Delivery::Uncertain(format!("{reason} Проверьте результат в истории."))
        } else {
            Delivery::Failed(reason.into())
        }
    }

    fn settle(e: &Arc<Engine>, p: Purchase, result: Delivery) {
        let e = e.clone();
        tokio::spawn(async move {
            let closed = || {
                e.roulette
                    .state
                    .lock()
                    .closed
                    .iter()
                    .find(|(id, _)| id == &p.redemption)
                    .map(|(_, c)| *c)
            };
            if closed() == Some(true) {
                return;
            }
            let r = p.reward;
            let same_channel = || e.ids().is_some_and(|ids| ids.broadcaster_id == p.channel);
            let mut status = "pending";
            let reason = match result {
                Delivery::Shown => {
                    if !same_channel() {
                        return;
                    }
                    if r.response.chat.enabled {
                        let mut response = r.response.clone();
                        response.media.enabled = false;
                        e.start_response(&response, &p.ctx, false).await;
                    }
                    if !r.roulette_confirm || !r.managed || closed().is_some() || !same_channel() {
                        return;
                    }
                    if !e
                        .auth
                        .has_scope(AccountKind::Broadcaster, "channel:manage:redemptions")
                    {
                        "Результат показан. Подтвердите награду вручную, у бота нет права управления баллами.".to_owned()
                    } else {
                        match e
                            .helix
                            .update_redemption_status(
                                AccountKind::Broadcaster,
                                &p.channel,
                                &r.reward_id,
                                &p.redemption,
                                "FULFILLED",
                            )
                            .await
                        {
                            Ok(()) => return,
                            Err(err) => {
                                format!("Результат показан. Twitch не подтвердил выполнение. {err}")
                            }
                        }
                    }
                }
                Delivery::Failed(why) => {
                    if r.managed && r.refund_if_unavailable && same_channel() && closed().is_none()
                    {
                        match e.refund(&r.reward_id, &p.redemption).await {
                            Ok(()) => status = "refunded",
                            Err(err) => {
                                tracing::warn!(target:"signorebot::roulette","Не удалось вернуть баллы: {err}")
                            }
                        }
                    }
                    why
                }
                Delivery::Uncertain(why) => why,
            };
            if let Some(canceled) = closed() {
                status = if canceled { "canceled" } else { "fulfilled" };
            }
            e.push_redemption(PendingRedemption {
                redemption_id: p.redemption,
                reward_id: r.reward_id,
                reward_title: r.reward_title,
                user: p.ctx.author,
                at: chrono::Utc::now().timestamp_millis(),
                reason,
                status: status.into(),
            });
        });
    }
}
enum Delivery {
    Failed(String),
    Uncertain(String),
    Shown,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::RouletteCell;

    #[test]
    fn ticket_intervals() {
        let mut r = Roulette {
            equal: false,
            cells: [("a", 6), ("b", 3), ("c", 1)]
                .into_iter()
                .map(|(id, weight)| RouletteCell {
                    id: id.into(),
                    text: id.into(),
                    weight,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let winners = |r: &Roulette, n| {
            (0..n)
                .map(|ticket| slot(r, ticket).unwrap())
                .collect::<String>()
        };
        assert_eq!(winners(&r, 10), "aaaaaabbbc");
        assert_eq!(slot(&r, 10), None);
        r.cells[1].enabled = false;
        assert_eq!(winners(&r, 7), "aaaaaac");
        r.equal = true;
        assert_eq!(winners(&r, 2), "ac");
        assert_eq!(slot(&r, 2), None);
        r.cells[0].enabled = false;
        assert!(r.check().is_err());
        r.cells[2].enabled = false;
        assert!(r.check().is_err());
    }
}
