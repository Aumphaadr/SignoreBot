//! Tauri-команды — тонкий слой над `Core`. Все ошибки — строки для UI.

use crate::config::migrate::MigrationReport;
use crate::config::{store, Config};
use crate::core::{Core, CoreStatus};
use crate::engine::periodic::{Scheduler, TimerStatus};
use crate::engine::shoutout::ShoutoutStatus;
use crate::logging::LogEntry;
use crate::media::{self, MediaFile, ProbeResult};
use crate::overlay::obs::{self, ObsSource};
use crate::secrets::AccountKind;
use crate::twitch::auth::DeviceCode;
use crate::twitch::helix::ChannelReward;
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

type Res<T> = Result<T, String>;

pub struct CoreState(pub Arc<Core>);

fn core(s: &State<'_, CoreState>) -> Arc<Core> {
    Arc::clone(&s.0)
}

// ---------------------------------------------------------------- статус

#[tauri::command]
pub fn status_get(s: State<'_, CoreState>) -> CoreStatus {
    core(&s).status()
}

#[tauri::command]
pub fn migration_dismiss(s: State<'_, CoreState>) {
    core(&s).dismiss_migration();
}

#[tauri::command]
pub fn log_history(s: State<'_, CoreState>) -> Vec<LogEntry> {
    core(&s).logs.history()
}

/// Сохранить кольцевой буфер логов в файл. Возвращает число записей.
#[tauri::command]
pub fn log_export(s: State<'_, CoreState>, path: String) -> Res<usize> {
    let entries = core(&s).logs.history();
    let mut out = String::new();
    for e in &entries {
        let t = chrono::DateTime::from_timestamp_millis(e.ts).map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S%.3f").to_string()).unwrap_or_default();
        out.push_str(&format!("[{t}] [{}] [{}] {}\n", e.level.to_uppercase(), e.target, e.message));
    }
    std::fs::write(&path, out).map_err(|e| e.to_string())?;
    Ok(entries.len())
}

// ---------------------------------------------------------------- конфиг

#[tauri::command]
pub async fn chat_overlay_test(s: State<'_, CoreState>, overlay_id: String, test: Option<crate::overlay::chat::ChatTest>) -> Res<()> {
    let c = core(&s);
    let path = c.config.read().overlays.iter().find(|o| o.id == overlay_id)
        .map(|overlay| overlay.path.clone()).ok_or("Оверлей удалён.")?;
    let message = crate::overlay::chat::test_message(test)?;
    if !c.hub.send_to_path_opt(&path, &message.to_string(), false) {
        return Err("Источник недоступен. Откройте в OBS сцену с этим браузерным источником и повторите тест.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn chat_overlay_catalog() -> Vec<crate::config::ChatStyle> { crate::config::chat_presets().to_vec() }

#[tauri::command]
pub fn roulette_status(s: State<'_, CoreState>) -> crate::engine::roulette::RouletteStatus {
    core(&s).engine.roulette.status()
}

#[tauri::command]
pub async fn roulette_launch(s: State<'_, CoreState>, roulette: crate::config::Roulette, test: bool) -> Res<()> {
    // Снимок из панели включает последние правки, даже пока автосохранение в пути.
    core(&s).engine.roulette.launch(roulette, test)
}

#[tauri::command]
pub async fn roulette_cancel(s: State<'_, CoreState>, id: String) -> Res<()> {
    core(&s).engine.roulette.cancel(&id);
    Ok(())
}

#[tauri::command]
pub async fn roulette_replay(s: State<'_, CoreState>, id: String) -> Res<()> {
    core(&s).engine.roulette.replay(&id)
}

#[tauri::command]
pub fn config_get(s: State<'_, CoreState>) -> Config {
    core(&s).config.read().clone()
}

/// Заменить одну верхнеуровневую секцию конфига.
#[tauri::command]
pub async fn config_set_section(s: State<'_, CoreState>, section: String, mut value: serde_json::Value) -> Res<Config> {
    let c = core(&s);
    tauri::async_runtime::spawn_blocking(move || {
        if section == "commands" { crate::config::migrate::migrate_command_replies(&mut value); }
        c.try_update_config(|cfg| {
            if section == "chatOverlay" {
                cfg.chat_overlay = serde_json::from_value(value).map_err(|e| format!("некорректные данные: {e}"))?;
            } else {
                let mut doc = serde_json::to_value(&*cfg).map_err(|e| e.to_string())?;
                let obj = doc.as_object_mut().ok_or("конфиг не объект")?;
                if !obj.contains_key(&section) { return Err(format!("неизвестная секция «{section}»")); }
                obj.insert(section, value);
                *cfg = serde_json::from_value(doc).map_err(|e| format!("некорректные данные: {e}"))?;
            }
            Ok(())
        })?;
        Ok(c.config.read().clone())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn config_export(s: State<'_, CoreState>) -> serde_json::Value {
    store::export_document(&core(&s).config.read())
}

/// Записать экспортированный документ в файл, выбранный пользователем.
#[tauri::command]
pub fn config_export_write(path: String, content: String) -> Res<()> {
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct ImportResult {
    pub report: MigrationReport,
    pub media_imported: usize,
    pub media_errors: Vec<String>,
}

/// Импорт конфига из файла (любой версии). Секреты и аккаунты не трогаются.
#[tauri::command]
pub fn config_import_file(s: State<'_, CoreState>, path: String) -> Res<ImportResult> {
    let c = core(&s);
    let text = std::fs::read_to_string(&path).map_err(|e| format!("не удалось прочитать файл: {e}"))?;
    let (imported, mut report) = store::parse_document(&text).map_err(|e| e.to_string())?;
    // Если оба аккаунта уже авторизованы — совет «авторизуйте заново» неуместен.
    if c.auth.both_ready() {
        report.notes.retain(|n| !n.contains("Токены"));
    }
    store::backup_file(&c.paths, &c.paths.config_file(), "before-import").map_err(|e| e.to_string())?;
    c.update_config(|cfg| {
        let keep_accounts = cfg.accounts.clone();
        let keep_net = cfg.network.clone();
        let keep_obs_pw = cfg.obs.password.clone();
        *cfg = imported;
        cfg.accounts = keep_accounts;
        cfg.network = keep_net;
        if cfg.obs.password.is_empty() {
            cfg.obs.password = keep_obs_pw;
        }
    })?;
    // Если рядом с файлом есть public/media (старая версия) — переносим медиа.
    let mut media_imported = 0;
    let mut media_errors = Vec::new();
    if let Some(dir) = std::path::Path::new(&path).parent() {
        for cand in [dir.join("public").join("media"), dir.join("media")] {
            if cand.is_dir() {
                let (n, errs) = media::import_dir(&c.paths, &cand);
                media_imported += n;
                media_errors.extend(errs);
                break;
            }
        }
    }
    tracing::info!(target: "signorebot::config", "Импортирован конфиг из {path}; медиа перенесено: {media_imported}");
    Ok(ImportResult { report, media_imported, media_errors })
}

// ---------------------------------------------------------------- авторизация

fn kind_of(k: &str) -> Res<AccountKind> {
    match k {
        "broadcaster" => Ok(AccountKind::Broadcaster),
        "bot" => Ok(AccountKind::Bot),
        _ => Err("kind должен быть broadcaster или bot".into()),
    }
}

#[tauri::command]
pub async fn auth_start(s: State<'_, CoreState>, kind: String) -> Res<DeviceCode> {
    let c = core(&s);
    let k = kind_of(&kind)?;
    c.auth.start_device_flow(k).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn auth_cancel(s: State<'_, CoreState>, kind: String) -> Res<()> {
    core(&s).auth.cancel_device_flow(kind_of(&kind)?);
    Ok(())
}

#[tauri::command]
pub async fn auth_logout(s: State<'_, CoreState>, kind: String) -> Res<()> {
    let c = core(&s);
    c.auth.logout(kind_of(&kind)?).await;
    Ok(())
}

/// Бот — тот же аккаунт, что и стример (один токен, объединённые права).
#[tauri::command]
pub fn auth_set_same_account(s: State<'_, CoreState>, on: bool) -> Res<()> {
    core(&s).set_same_account(on)
}

#[tauri::command]
pub async fn auth_refresh(s: State<'_, CoreState>, kind: String) -> Res<()> {
    let c = core(&s);
    let k = kind_of(&kind)?;
    c.auth.refresh_account(k).await.map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- медиа

fn list_media(c: &Core) -> Res<Vec<MediaFile>> {
    let cfg = c.config.read().clone();
    let mut files = media::list(&c.paths, &cfg).map_err(|e| e.to_string())?;
    let used = c.engine.roulette.referenced_media();
    for file in &mut files {
        file.used |= used.contains(&file.name);
    }
    Ok(files)
}

#[tauri::command]
pub fn media_list(s: State<'_, CoreState>) -> Res<Vec<MediaFile>> {
    list_media(&core(&s))
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct MediaImportResult {
    pub files: Vec<MediaFile>,
    pub errors: Vec<String>,
}

#[tauri::command]
pub fn media_import(s: State<'_, CoreState>, paths: Vec<String>) -> MediaImportResult {
    let c = core(&s);
    let mut files = Vec::new();
    let mut errors = Vec::new();
    for p in paths {
        match media::import(&c.paths, std::path::Path::new(&p)) {
            Ok(f) => {
                tracing::info!(target: "signorebot::media", "Добавлен файл «{}»", f.name);
                files.push(f);
            }
            Err(e) => errors.push(format!("{p}: {e}")),
        }
    }
    MediaImportResult { files, errors }
}

#[tauri::command]
pub fn media_delete(s: State<'_, CoreState>, name: String) -> Res<()> {
    let c = core(&s);
    if c.engine.roulette.uses(&name) { return Err("Файл нужен рулетке в очереди.".into()); }
    media::delete(&c.paths, &name).map_err(|e| e.to_string())?;
    let mut removed = 0;
    c.update_config(|cfg| removed = media::remove_from_sets(cfg, &name))?;
    if removed > 0 {
        c.emit_changed("config");
        tracing::info!(target: "signorebot::media", "Удалён файл «{name}» (убран из наборов: {removed})");
    } else {
        tracing::info!(target: "signorebot::media", "Удалён файл «{name}»");
    }
    Ok(())
}

/// Окно файла на вкладке «Медиа»: новое имя (пустое или прежнее — без переименования)
/// и список наборов, в которых файл должен состоять. Одна атомарная правка конфига.
#[tauri::command]
pub fn media_update(s: State<'_, CoreState>, name: String, new_name: String, sets: Vec<String>) -> Res<String> {
    let c = core(&s);
    if !new_name.trim().is_empty() && new_name.trim() != name && c.engine.roulette.uses(&name) {
        return Err("Дождитесь окончания показа рулетки перед переименованием.".into());
    }
    let mut out: Result<String, String> = Ok(name.clone());
    let mut set_changes = 0usize;
    c.update_config(|cfg| {
        let final_name = if !new_name.trim().is_empty() && new_name.trim() != name {
            match media::rename(&c.paths, cfg, &name, &new_name) {
                Ok(n) => n,
                Err(e) => {
                    out = Err(e.to_string());
                    return;
                }
            }
        } else {
            name.clone()
        };
        for ms in cfg.media_sets.iter_mut() {
            let want = media::kind_of(&final_name) != "font" && sets.contains(&ms.id);
            let has = ms.files.contains(&final_name);
            if want && !has {
                ms.files.push(final_name.clone());
                set_changes += 1;
            } else if !want && has {
                ms.files.retain(|f| f != &final_name);
                set_changes += 1;
            }
        }
        out = Ok(final_name);
    })?;
    let final_name = out?;
    if final_name != name {
        c.engine.roulette.rename_history_media(&name, &final_name);
        tracing::info!(target: "signorebot::media", "Файл «{name}» переименован в «{final_name}», ссылки обновлены");
    }
    if set_changes > 0 {
        tracing::info!(target: "signorebot::media", "Файл «{final_name}»: наборы обновлены ({set_changes})");
    }
    c.emit_changed("config");
    Ok(final_name)
}

#[tauri::command]
pub fn media_delete_unused(s: State<'_, CoreState>) -> Res<usize> {
    let c = core(&s);
    let list = list_media(&c)?;
    let mut n = 0;
    for f in list.into_iter().filter(|f| !f.used && !c.engine.roulette.uses(&f.name)) {
        if media::delete(&c.paths, &f.name).is_ok() {
            n += 1;
        }
    }
    tracing::info!(target: "signorebot::media", "Удалено неиспользуемых файлов: {n}");
    Ok(n)
}

#[tauri::command]
pub fn media_probe(s: State<'_, CoreState>, name: String) -> Res<ProbeResult> {
    media::probe(&core(&s).paths, &name).map_err(|e| e.to_string())
}

/// URL медиа для предпросмотра в панели.
#[tauri::command]
pub fn media_url(s: State<'_, CoreState>, name: String) -> Res<String> {
    let c = core(&s);
    let st = c.server_status();
    let port = st.address.as_ref().and_then(|a| a.rsplit(':').next()).and_then(|p| p.parse::<u16>().ok()).unwrap_or(st.port);
    let name = crate::paths::safe_file_name(&name).ok_or("недопустимое имя")?;
    Ok(format!("http://127.0.0.1:{port}/media/{}?key={}", urlencoding(&name), st.overlay_key))
}

/// Кодирование сегмента пути: пробел → `%20`. Раньше здесь был `form_urlencoded`,
/// который даёт `+`, а сегмент пути (в отличие от строки запроса) `+` в пробел не
/// превращает; пока имена файлов не могли содержать пробелы, разницы не было.
fn urlencoding(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

// ---------------------------------------------------------------- действия

#[tauri::command]
pub async fn event_test(s: State<'_, CoreState>, event_type: String, extra: Option<serde_json::Value>) -> Res<()> {
    let c = core(&s);
    let mut vars = crate::engine::Engine::test_event_vars(&event_type);
    if let Some(serde_json::Value::Object(m)) = extra {
        for (k, v) in m {
            vars.insert(k, v.as_str().map(String::from).unwrap_or_else(|| v.to_string()));
        }
    }
    tracing::info!(target: "signorebot::events", "Тестовое событие «{event_type}»");
    c.engine.handle_event(&event_type, vars).await;
    Ok(())
}

#[tauri::command]
pub async fn periodic_trigger(s: State<'_, CoreState>, id: String) -> Res<()> {
    let c = core(&s);
    let ev = c.config.read().periodic_events.iter().find(|p| p.id == id).cloned().ok_or("событие не найдено")?;
    tracing::info!(target: "signorebot::periodic", "Таймер «{}» запущен вручную", ev.name);
    Scheduler::trigger(&c.engine, &ev).await;
    Ok(())
}

#[tauri::command]
pub fn periodic_status(s: State<'_, CoreState>) -> Vec<TimerStatus> {
    let c = core(&s);
    c.scheduler.status(&c.engine)
}

#[tauri::command]
pub fn shoutout_status(s: State<'_, CoreState>) -> ShoutoutStatus {
    core(&s).engine.shoutout.status()
}

#[tauri::command]
pub fn shoutout_trigger(s: State<'_, CoreState>, username: String) -> Res<()> {
    let c = core(&s);
    c.engine.shoutout.enqueue_manual(&username)?;
    c.engine.shoutout.notify_handle().notify_one();
    Ok(())
}

#[tauri::command]
pub fn shoutout_remove(s: State<'_, CoreState>, id: u64) -> Res<()> {
    core(&s).engine.shoutout.remove(id).map(|_| ())
}

#[tauri::command]
pub fn shoutout_reset(s: State<'_, CoreState>) {
    core(&s).engine.shoutout.reset_done();
}

#[tauri::command]
pub async fn rewards_channel(s: State<'_, CoreState>) -> Res<Vec<ChannelReward>> {
    let c = core(&s);
    let account = c.auth.info(AccountKind::Broadcaster).ok_or("Стример не авторизован")?;
    let mut rewards = c.helix.custom_rewards(AccountKind::Broadcaster, &account.user_id).await.map_err(|e| e.to_string())?;
    let config = c.config.read();
    for reward in &mut rewards {
        if !reward.has_custom_image {
            if let Some(image) = config.rewards.iter().find(|r| r.reward_id == reward.id).and_then(|r| r.copied_image.as_ref()) { reward.image = Some(image.clone()); }
        }
    }
    Ok(rewards)
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct ManagedCopyResult {
    pub new_reward_id: String,
    pub new_title: String,
    pub original_reward_id: String,
    pub original_title: String,
    pub rewards_url: String,
    pub image_saved: bool,
    pub image_warning: Option<String>,
}

/// Создать управляемую копию награды (созданную нашим приложением) с теми же
/// параметрами и перевести реакцию на неё. Копия получает пометку «(бот)»
/// в названии, пока оригинал не удалён: Twitch не допускает двух наград с
/// одним названием.
#[tauri::command]
pub async fn reward_create_managed_copy(s: State<'_, CoreState>, id: String) -> Res<ManagedCopyResult> {
    let c = core(&s);
    let ids = c.engine.ids().ok_or("Стример не авторизован")?;
    if !c.auth.has_scope(AccountKind::Broadcaster, "channel:manage:redemptions") {
        return Err("Нужно право «channel:manage:redemptions»: авторизуйте стримера заново на вкладке «Авторизация», Twitch запросит его одним кодом".into());
    }
    let reward = c.config.read().rewards.iter().find(|r| r.id == id).cloned().ok_or("реакция не найдена")?;
    let channel = c.helix.custom_rewards(AccountKind::Broadcaster, &ids.broadcaster_id).await.map_err(|e| e.to_string())?;
    let orig = channel.iter().find(|r| r.id == reward.reward_id).ok_or("награды нет на канале — нечего копировать")?;
    if orig.is_managed {
        return Err("эта награда уже создана через бота".into());
    }
    let login = c.auth.info(AccountKind::Broadcaster).map(|i| i.login).unwrap_or_default();
    let (copied_image, image_warning) = if orig.has_custom_image {
        match orig.image.as_deref() {
            Some(url) => match c.helix.preserve_reward_image(url).await { Ok(image) => (Some(image), None), Err(e) => (None, Some(e)) },
            None => (None, None),
        }
    } else { (None, None) };
    let image_saved = copied_image.is_some();
    let spec = crate::twitch::helix::NewReward::managed_copy(orig);
    let created = c.helix.create_custom_reward(AccountKind::Broadcaster, &ids.broadcaster_id, &spec).await.map_err(|e| format!("Twitch не создал награду: {e}"))?;
    let (orig_id, orig_title) = (orig.id.clone(), orig.title.clone());
    c.update_config(|cfg| {
        if let Some(r) = cfg.rewards.iter_mut().find(|r| r.id == id) {
            r.original_reward_id = Some(orig_id.clone());
            r.copied_image = copied_image.clone();
            r.reward_id = created.id.clone();
            r.reward_title = created.title.clone();
            r.managed = true;
        }
    })?;
    tracing::info!(target: "signorebot::rewards", "Создана управляемая копия награды «{}» → «{}»; реакция переведена на копию", orig_title, created.title);
    c.emit_changed("rewards");
    Ok(ManagedCopyResult { new_reward_id: created.id, new_title: created.title, original_reward_id: orig_id, original_title: orig_title, rewards_url: format!("https://dashboard.twitch.tv/u/{login}/viewer-rewards/channel-points/rewards"), image_saved, image_warning })
}

/// Export all three Twitch icon sizes into a new folder inside the selected directory.
#[tauri::command]
pub async fn reward_images_save(s: State<'_, CoreState>, id: String, directory: String) -> Res<String> {
    let c = core(&s);
    let data_url = c.config.read().rewards.iter().find(|r| r.id == id).and_then(|r| r.copied_image.clone()).ok_or("Оригинальная картинка не сохранена")?;
    tauri::async_runtime::spawn_blocking(move || crate::reward_images::export(&data_url, std::path::Path::new(&directory)).map(|folder|folder.to_string_lossy().into_owned()))
        .await.map_err(|e|e.to_string())?
}

fn check_reward_spec(spec: &crate::twitch::helix::NewReward) -> Result<(), String> {
    let t = spec.title.trim();
    if t.is_empty() {
        return Err("у награды должно быть название".into());
    }
    if t.chars().count() > 45 {
        return Err("название награды — не длиннее 45 символов (правило Twitch)".into());
    }
    if spec.cost == 0 {
        return Err("стоимость награды — не меньше 1 балла".into());
    }
    if spec.prompt.chars().count() > 200 {
        return Err("подсказка зрителю — не длиннее 200 символов (правило Twitch)".into());
    }
    Ok(())
}

fn twitch_reward_error(e: crate::twitch::helix::HelixError) -> String {
    let s = e.to_string();
    if s.contains("400") && s.to_lowercase().contains("title") || s.contains("CREATE_CUSTOM_REWARD_DUPLICATE_REWARD") || s.to_lowercase().contains("duplicate") {
        return "Twitch отказал: награда с таким названием уже есть на канале".into();
    }
    if s.contains("CREATE_CUSTOM_REWARD_TOO_MANY_REWARDS") || s.to_lowercase().contains("too many") {
        return "Twitch отказал: на канале уже 50 наград — больше нельзя".into();
    }
    format!("Twitch отказал: {s}")
}

/// «Новая награда на Twitch»: создать награду с нуля от имени приложения.
/// Реакцию к ней панель настраивает следующим шагом.
/// Панель загрузилась и отрисовалась — сторож загрузки (`lib.rs`) молчит.
#[tauri::command]
pub fn panel_ready(app: tauri::AppHandle) {
    use tauri::Manager;
    if let Some(p) = app.try_state::<crate::PanelReady>() {
        if !p.0.swap(true, std::sync::atomic::Ordering::SeqCst) {
            tracing::info!(target: "signorebot::core", "Панель загружена");
        }
    }
}

#[tauri::command]
pub async fn reward_create_twitch(s: State<'_, CoreState>, spec: crate::twitch::helix::NewReward) -> Res<crate::twitch::helix::ChannelReward> {
    let c = core(&s);
    let ids = c.engine.ids().ok_or("Стример не авторизован")?;
    if !c.auth.has_scope(AccountKind::Broadcaster, "channel:manage:redemptions") {
        return Err("Нужно право «channel:manage:redemptions»: авторизуйте стримера заново на вкладке «Авторизация»".into());
    }
    check_reward_spec(&spec)?;
    let mut spec = spec;
    spec.title = spec.title.trim().to_string();
    let created = c.helix.create_custom_reward(AccountKind::Broadcaster, &ids.broadcaster_id, &spec).await.map_err(twitch_reward_error)?;
    tracing::info!(target: "signorebot::rewards", "Создана награда «{}» ({} баллов) через бота", created.title, created.cost);
    c.emit_changed("rewards");
    Ok(created)
}

/// Изменить параметры награды, созданной через бота (стоимость, подсказка,
/// лимиты…). Название реакции в конфиге подтягивается следом.
#[tauri::command]
pub async fn reward_update_twitch(s: State<'_, CoreState>, reward_id: String, spec: crate::twitch::helix::NewReward) -> Res<crate::twitch::helix::ChannelReward> {
    let c = core(&s);
    let ids = c.engine.ids().ok_or("Стример не авторизован")?;
    if !c.auth.has_scope(AccountKind::Broadcaster, "channel:manage:redemptions") {
        return Err("Нужно право «channel:manage:redemptions»: авторизуйте стримера заново на вкладке «Авторизация»".into());
    }
    check_reward_spec(&spec)?;
    let mut spec = spec;
    spec.title = spec.title.trim().to_string();
    let updated = c.helix.update_custom_reward(AccountKind::Broadcaster, &ids.broadcaster_id, &reward_id, &spec).await.map_err(twitch_reward_error)?;
    let title = updated.title.clone();
    let mut renamed = false;
    c.update_config(|cfg| {
        if let Some(r) = cfg.rewards.iter_mut().find(|r| r.reward_id == reward_id) {
            if r.reward_title != title {
                r.reward_title = title.clone();
                renamed = true;
            }
        }
    })?;
    tracing::info!(target: "signorebot::rewards", "Награда «{}» изменена через бота{}", title, if renamed { " (в том числе название)" } else { "" });
    c.emit_changed("rewards");
    Ok(updated)
}

/// Удалить награду на Twitch (только созданную через бота) вместе с реакцией.
#[tauri::command]
pub async fn reward_delete_twitch(s: State<'_, CoreState>, id: String) -> Res<String> {
    let c = core(&s);
    let ids = c.engine.ids().ok_or("Стример не авторизован")?;
    if !c.auth.has_scope(AccountKind::Broadcaster, "channel:manage:redemptions") {
        return Err("Нужно право «channel:manage:redemptions»: авторизуйте стримера заново на вкладке «Авторизация»".into());
    }
    let reward = c.config.read().rewards.iter().find(|r| r.id == id).cloned().ok_or("реакция не найдена")?;
    c.helix.delete_custom_reward(AccountKind::Broadcaster, &ids.broadcaster_id, &reward.reward_id).await
        .map_err(|e| format!("Twitch не удалил награду ({e}). Удалять через бота можно только награды, созданные через бота"))?;
    c.update_config(|cfg| cfg.rewards.retain(|r| r.id != id))?;
    tracing::info!(target: "signorebot::rewards", "Награда «{}» удалена на Twitch через бота, реакция убрана", reward.reward_title);
    c.emit_changed("rewards");
    Ok(reward.reward_title)
}

/// Убрать пометку «(бот)» из названия копии — после того как оригинал удалён.
#[tauri::command]
pub async fn reward_finish_managed_copy(s: State<'_, CoreState>, id: String) -> Res<String> {
    let c = core(&s);
    let ids = c.engine.ids().ok_or("Стример не авторизован")?;
    let reward = c.config.read().rewards.iter().find(|r| r.id == id).cloned().ok_or("реакция не найдена")?;
    if !reward.managed {
        return Err("награда не создана через бота".into());
    }
    let title = reward.reward_title.trim_end_matches(" (бот)").to_string();
    if title == reward.reward_title {
        return Ok(title);
    }
    c.helix.update_custom_reward_title(AccountKind::Broadcaster, &ids.broadcaster_id, &reward.reward_id, &title).await
        .map_err(|e| format!("Twitch не переименовал награду ({e}). Обычно это значит, что оригинал с таким названием ещё не удалён"))?;
    c.update_config(|cfg| {
        if let Some(r) = cfg.rewards.iter_mut().find(|r| r.id == id) {
            r.reward_title = title.clone();
            r.original_reward_id = None;
        }
    })?;
    c.emit_changed("rewards");
    Ok(title)
}

#[tauri::command]
pub fn redemptions_list(s: State<'_, CoreState>) -> Vec<crate::engine::PendingRedemption> {
    core(&s).engine.redemptions()
}

#[tauri::command]
pub fn redemption_dismiss(s: State<'_, CoreState>, id: String) {
    core(&s).engine.dismiss_redemption(&id);
}

/// Вернуть баллы вручную из панели (только награды, созданные ботом).
#[tauri::command]
pub async fn redemption_refund(s: State<'_, CoreState>, id: String) -> Res<()> {
    let c = core(&s);
    let entry = c.engine.redemptions().into_iter().find(|r| r.redemption_id == id).ok_or("погашение не найдено")?;
    c.engine.refund(&entry.reward_id, &entry.redemption_id).await?;
    c.engine.on_redemption_update(&entry.redemption_id, "canceled");
    Ok(())
}

/// Ссылка на очередь запросов Twitch (её видят стример и модераторы).
#[tauri::command]
pub fn rewards_queue_url(s: State<'_, CoreState>) -> String {
    let login = core(&s).auth.info(AccountKind::Broadcaster).map(|i| i.login).unwrap_or_default();
    format!("https://www.twitch.tv/popout/{login}/reward-queue")
}

#[tauri::command]
pub async fn chat_send(s: State<'_, CoreState>, text: String) -> Res<()> {
    let c = core(&s);
    let t = text.trim();
    if t.is_empty() {
        return Err("пустое сообщение".into());
    }
    if c.engine.say(&crate::engine::message::truncate_chars(t, 500)).await {
        Ok(())
    } else {
        Err("не удалось отправить (см. логи)".into())
    }
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct ViewersInfo {
    pub cached: Vec<String>,
    pub recent: Vec<String>,
}

#[tauri::command]
pub fn viewers_get(s: State<'_, CoreState>) -> ViewersInfo {
    let (cached, recent) = core(&s).engine.viewers_snapshot();
    ViewersInfo { cached, recent }
}

// ---------------------------------------------------------------- оверлеи / OBS

/// Очистить очередь (и immediate) на оверлее; `path` пуст — на всех.
#[tauri::command]
pub async fn overlay_clear(s: State<'_, CoreState>, path: Option<String>, all: bool) -> Res<()> {
    let c = core(&s);
    c.engine.roulette.clear(path.as_deref().filter(|p| !p.is_empty()), all);
    let msg = serde_json::json!({ "command": if all { "clearAll" } else { "clearQueue" } }).to_string();
    match path.filter(|p| !p.is_empty()) {
        Some(p) => {
            // «Стоп» — сразу: и отложенную очередь выбросить, и в неё не вставать
            let dropped = c.hub.clear_pending(&p);
            if dropped > 0 {
                tracing::info!(target: "signorebot::overlay", "Оверлей «{p}»: очередь очищена, отложенных выброшено: {dropped}");
            }
            c.hub.send_to_path_opt(&p, &msg, false);
        }
        None => {
            c.hub.clear_all_pending();
            c.hub.broadcast(&msg);
        }
    }
    tracing::info!(target: "signorebot::overlay", "Оверлеи: {}", if all { "остановлено всё" } else { "очередь очищена" });
    Ok(())
}

/// Тестовая отправка медиа на оверлей.
#[derive(serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct TestOutcome {
    pub chat_enabled: bool,
    pub media_enabled: bool,
    pub chat_sent: bool,
    pub media_sent: bool,
    pub media_unavailable: bool,
    pub running: bool,
}

/// Кнопка «Тест» в редакторе: выполнить реакцию как есть — текст в чат и
/// медиа на оверлей. `event_type` подставляет образцовые переменные события,
/// `vars` — свои (TestUser по умолчанию).
#[tauri::command]
pub async fn response_test(s: State<'_, CoreState>, response: crate::config::Response, vars: std::collections::BTreeMap<String, String>, event_type: Option<String>) -> Res<TestOutcome> {
    let c = core(&s);
    let mut all: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
    all.insert("user".into(), "TestUser".into());
    all.insert("target".into(), "TestUser".into());
    all.insert("message".into(), "тест".into());
    if let Some(t) = &event_type {
        all.extend(crate::engine::Engine::test_event_vars(t));
    }
    all.extend(vars);
    let ctx = crate::engine::ActionCtx {
        author: all.get("user").cloned().unwrap_or_else(|| "TestUser".into()),
        target: all.get("target").cloned(),
        vars: all,
        label: "Тест".into(),
        antispam_user: None,
        reply_to: None,
    };
    let out = c.engine.execute_full(&response, &ctx).await;
    Ok(TestOutcome {
        chat_enabled: response.chat.enabled && !response.chat.components.is_empty(),
        media_enabled: response.media.enabled && (!response.media.file.is_empty() || (response.media.text.enabled && !response.media.text.content.trim().is_empty())),
        chat_sent: out.chat_sent,
        media_sent: out.media_sent,
        media_unavailable: out.media_unavailable,
        running: c.is_running(),
    })
}

#[tauri::command]
pub async fn obs_test(s: State<'_, CoreState>) -> Res<Vec<ObsSource>> {
    let settings = core(&s).config.read().obs.clone();
    obs::test_connection(&settings).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn obs_refresh(s: State<'_, CoreState>) -> Res<Vec<String>> {
    let c = core(&s);
    let settings = c.config.read().obs.clone();
    let names: Vec<String> = settings.browser_sources.iter().map(|b| b.input_name.clone()).collect();
    if names.is_empty() {
        return Err("Нет привязок Browser Source".into());
    }
    obs::refresh_browser_sources(&settings, &names).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn obs_set_url(s: State<'_, CoreState>, input_name: String, overlay_path: String) -> Res<String> {
    let c = core(&s);
    let settings = c.config.read().obs.clone();
    let url = c.overlay_status().into_iter().find(|o| o.path == overlay_path).map(|o| o.url).ok_or("оверлей не найден")?;
    let changed = obs::set_browser_source_url(&settings, &input_name, &url).await.map_err(|e| e.to_string())?;
    if changed {
        tracing::info!(target: "signorebot::obs", "Источнику «{input_name}» прописан URL оверлея «{overlay_path}»");
        Ok(format!("URL прописан в источник «{input_name}»"))
    } else {
        Ok(format!("У источника «{input_name}» уже этот адрес — ничего не менял"))
    }
}

/// «Подобрать по адресам»: привязать Browser Source к оверлеям по их URL.
#[tauri::command]
pub async fn obs_match_sources(s: State<'_, CoreState>) -> Res<Vec<crate::config::ObsBrowserSource>> {
    let c = core(&s);
    let settings = c.config.read().obs.clone();
    let paths: Vec<String> = c.config.read().overlays.iter().map(|o| o.path.clone()).collect();
    let found = obs::match_sources(&settings, &paths).await.map_err(|e| e.to_string())?;
    let bindings: Vec<crate::config::ObsBrowserSource> = found.into_iter().map(|(overlay_path, input_name)| crate::config::ObsBrowserSource { overlay_path, input_name }).collect();
    if !bindings.is_empty() {
        let b2 = bindings.clone();
        c.update_config(|cfg| {
            for b in &b2 {
                if let Some(x) = cfg.obs.browser_sources.iter_mut().find(|x| x.overlay_path == b.overlay_path) {
                    x.input_name = b.input_name.clone();
                } else {
                    cfg.obs.browser_sources.push(b.clone());
                }
            }
        })?;
        c.emit_changed("config");
        tracing::info!(target: "signorebot::obs", "Browser Source подобраны по адресам: {}", b2.iter().map(|b| format!("{} → «{}»", b.overlay_path, b.input_name)).collect::<Vec<_>>().join(", "));
    }
    Ok(bindings)
}

#[tauri::command]
pub fn overlay_key_regenerate(s: State<'_, CoreState>) -> Res<String> {
    let c = core(&s);
    let key = crate::config::random_key();
    let k2 = key.clone();
    c.update_config(move |cfg| cfg.network.overlay_key = k2)?;
    tracing::warn!(target: "signorebot::server", "Ключ оверлеев перевыпущен — обновите URL в OBS");
    Ok(key)
}

/// Проверить обновления по релизам GitHub (`updates.repoUrl` из конфига).
#[tauri::command]
pub async fn updates_check(s: State<'_, CoreState>) -> Res<crate::updates::UpdateInfo> {
    core(&s).check_updates().await
}

#[tauri::command]
pub fn app_open_data_dir(s: State<'_, CoreState>) -> Res<()> {
    let p = core(&s).paths.root.clone();
    open::that(p).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Каталог данных

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "api.ts")]
pub struct DataDirInfo {
    pub current: String,
    pub default: String,
    pub source: crate::paths::PathSource,
}

#[tauri::command]
pub fn data_dir_info(s: State<'_, CoreState>) -> DataDirInfo {
    let p = &core(&s).paths;
    DataDirInfo { current: p.root.to_string_lossy().into_owned(), default: p.default_root.to_string_lossy().into_owned(), source: p.source }
}

/// Переключить каталог данных. `path = None` — вернуться к стандартному.
/// При `copy` содержимое текущего каталога (конфиг, медиа, резервные копии,
/// файл секретов) копируется в новый; старое не удаляется. Применяется после
/// перезапуска приложения. Возвращает число скопированных файлов.
#[tauri::command]
pub fn data_dir_set(s: State<'_, CoreState>, path: Option<String>, copy: bool) -> Res<u64> {
    let c = core(&s);
    // конфиг пишем из памяти — он свежее файла на диске
    let cfg_bytes = serde_json::to_vec_pretty(&*c.config.read()).map_err(|e| e.to_string())?;
    let target = path.as_deref().map(str::trim).filter(|p| !p.is_empty()).map(std::path::PathBuf::from);
    let (dir, copied) = crate::paths::relocate(&c.paths, target, copy, &cfg_bytes)?;
    tracing::info!(target: "signorebot::core", "Каталог данных после перезапуска: {} (скопировано файлов: {copied})", dir.display());
    Ok(copied)
}

/// Перезапустить приложение (после смены каталога данных).
#[tauri::command]
pub fn app_restart(app: tauri::AppHandle) {
    app.restart();
}

#[cfg(test)]
mod url_tests {
    #[test]
    fn path_segment_encoding_keeps_spaces_as_percent20() {
        assert_eq!(super::urlencoding("Мой клип (финал).mp4"), "%D0%9C%D0%BE%D0%B9%20%D0%BA%D0%BB%D0%B8%D0%BF%20%28%D1%84%D0%B8%D0%BD%D0%B0%D0%BB%29.mp4");
        assert_eq!(super::urlencoding("a-b_c.d~e"), "a-b_c.d~e");
        assert_eq!(super::urlencoding("a+b"), "a%2Bb");
    }
}

// ---------------------------------------------------------------- chat reader
/// Reader composer is a manual streamer message, so it must not be marked as a bot echo.
#[tauri::command]
pub async fn chat_reader_send(s: State<'_, CoreState>, text: String) -> Res<()> {
    let c = core(&s);
    let account = c.auth.info(AccountKind::Broadcaster).ok_or("Сначала авторизуйте стримера")?;
    if !c.auth.is_ready(AccountKind::Broadcaster) { return Err("Аккаунт стримера не готов: проверьте авторизацию".into()); }
    if !c.auth.has_scope(AccountKind::Broadcaster, "user:write:chat") { return Err("Чтобы писать от своего имени, заново авторизуйте стримера".into()); }
    let text = validate_reader_message(&text)?;
    let sent = c.helix.send_chat_message(AccountKind::Broadcaster, &account.user_id, &account.user_id, text, None).await.map_err(|e| e.to_string())?;
    if !sent.is_sent { return Err(sent.drop_reason.map(|r| format!("Twitch не отправил сообщение: {} ({})", r.message, r.code)).unwrap_or_else(|| "Twitch не отправил сообщение".into())); }
    Ok(())
}
fn validate_reader_message(text: &str) -> Res<&str> {
    let text = text.trim();
    if text.is_empty() { return Err("Пустое сообщение".into()); }
    if text.chars().count() > 500 { return Err("Сообщение длиннее 500 символов".into()); }
    Ok(text)
}
#[tauri::command]
pub fn chat_history(s: State<'_, CoreState>) -> crate::chat::ChatHistory { core(&s).engine.reader.snapshot() }
#[tauri::command]
pub fn chat_mark(s: State<'_, CoreState>, generation: u32, ids: Vec<String>, read: bool) {
    core(&s).engine.reader.mark(generation, &ids, read);
}
#[tauri::command]
pub async fn chat_badges(s: State<'_, CoreState>) -> Res<Vec<crate::twitch::helix::BadgeSet>> {
    let c = core(&s); let info = c.auth.info(AccountKind::Broadcaster).ok_or("Сначала авторизуйте стримера")?;
    c.helix.chat_badges(&info.user_id).await.map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn chat_moderate(s: State<'_, CoreState>, generation: u32, id: String, action: String, seconds: Option<u32>, reason: String) -> Res<()> {
    let c = core(&s); let channel = c.auth.info(AccountKind::Broadcaster).ok_or("Сначала авторизуйте стримера")?;
    let history = c.engine.reader.snapshot();
    if history.channel_id != channel.user_id || history.generation != generation { return Err("Канал изменился. Действие отменено".into()); }
    let e = history.entries.iter().find(|e| e.id == id).ok_or("Сообщение уже вышло из истории")?;
    validate_chat_action(e, &channel.user_id, &action, seconds, &reason)?;
    match action.as_str() {
        "delete" => {
            if !c.auth.has_scope(AccountKind::Broadcaster, "moderator:manage:chat_messages") { return Err("Для удаления сообщения заново авторизуйте стримера".into()); }
            c.helix.delete_chat_message(AccountKind::Broadcaster, &channel.user_id, &channel.user_id, &e.message_id).await.map_err(|e| e.to_string())?;
            c.engine.reader.delete(&e.message_id);
        }
        "warn" => {
            if !c.auth.has_scope(AccountKind::Broadcaster, "moderator:manage:warnings") { return Err("Для предупреждений заново авторизуйте стримера: нужно право moderator:manage:warnings".into()); }
            c.helix.warn_user(&channel.user_id, &e.user_id, reason.trim()).await.map_err(|e| e.to_string())?;
        }
        "timeout" | "ban" => {
            if !c.auth.has_scope(AccountKind::Broadcaster, "moderator:manage:banned_users") { return Err("Для мута и бана заново авторизуйте стримера: нужно право moderator:manage:banned_users".into()); }
            c.helix.ban_user(&channel.user_id, &e.user_id, if action == "timeout" { seconds } else { None }, &reason).await.map_err(|e| e.to_string())?;
        }
        _ => unreachable!(),
    }
    Ok(())
}
fn validate_chat_action(e: &crate::chat::ChatEntry, broadcaster: &str, action: &str, seconds: Option<u32>, reason: &str) -> Res<()> {
    if !["delete", "warn", "timeout", "ban"].contains(&action) { return Err("Неизвестное действие".into()); }
    if e.is_reward || !e.reward_id.is_empty() { return Err("Для наград действия модерации недоступны".into()); }
    if e.user_id.is_empty() || e.user_id == broadcaster || e.badges.iter().any(|b| b.set_id == "moderator" || b.set_id == "broadcaster") { return Err("Действие недоступно для этого пользователя".into()); }
    if e.message_id.is_empty() || e.deleted { return Err("У этой записи нет доступного сообщения Twitch".into()); }
    if action == "timeout" && !seconds.is_some_and(|n| (1..=1_209_600).contains(&n)) { return Err("Мут: от 1 секунды до 14 дней".into()); }
    if action == "warn" && reason.trim().is_empty() { return Err("Укажите причину предупреждения".into()); }
    if reason.chars().count() > 500 { return Err("Причина длиннее 500 символов".into()); }
    Ok(())
}
#[tauri::command]
pub async fn twitch_view(app: tauri::AppHandle, s: State<'_, CoreState>, native: State<'_, crate::twitch_view::NativeChat>, bounds: Option<crate::twitch_view::ViewBounds>, reload: bool) -> Res<()> {
    let c = core(&s);
    crate::twitch_view::update(&app, &native, &c.paths.root, c.auth.info(AccountKind::Broadcaster).map(|a| a.login), bounds, reload)
}

#[cfg(test)]
mod reader_action_tests {
    use super::*;
    #[test] fn reward_entries_have_no_moderation_actions() {
        let e = crate::chat::ChatEntry { user_id:"viewer".into(), message_id:"message".into(), is_reward:true, ..Default::default() };
        for action in ["delete","warn","timeout","ban"] { assert!(validate_chat_action(&e,"streamer",action,Some(60),"Reason").is_err()); }
    }
    #[test] fn streamer_messages_validate_without_truncating() {
        assert_eq!(validate_reader_message(" !hello ").unwrap(), "!hello");
        assert!(validate_reader_message(" ").is_err());
        assert!(validate_reader_message(&"я".repeat(500)).is_ok());
        assert!(validate_reader_message(&"я".repeat(501)).is_err());
    }
    #[test] fn warnings_require_a_reason_and_a_fixed_valid_target() {
        let e = crate::chat::ChatEntry { user_id: "viewer".into(), message_id: "m".into(), ..Default::default() };
        assert!(validate_chat_action(&e,"streamer","warn",None,"").is_err());
        assert!(validate_chat_action(&e,"streamer","warn",None," ").is_err());
        assert!(validate_chat_action(&e,"streamer","warn",None,"Не спойлерить").is_ok());
        assert!(validate_chat_action(&e,"streamer","warn",None,&"я".repeat(501)).is_err());
        assert!(validate_chat_action(&e,"viewer","warn",None,"Не спойлерить").is_err());
    }
    #[test] fn actions_validate_fixed_message_and_limits() {
        let mut e = crate::chat::ChatEntry { user_id: "viewer".into(), message_id: "m".into(), ..Default::default() };
        assert!(validate_chat_action(&e,"streamer","timeout",Some(600),"").is_ok());
        for seconds in [None,Some(0),Some(1_209_601)] { assert!(validate_chat_action(&e,"streamer","timeout",seconds,"").is_err()); }
        assert!(validate_chat_action(&e,"streamer","ban",None,&"я".repeat(500)).is_ok());
        assert!(validate_chat_action(&e,"streamer","ban",None,&"я".repeat(501)).is_err());
        assert!(validate_chat_action(&e,"viewer","delete",None,"").is_err());
        e.deleted=true; assert!(validate_chat_action(&e,"streamer","delete",None,"").is_err());
    }
}
