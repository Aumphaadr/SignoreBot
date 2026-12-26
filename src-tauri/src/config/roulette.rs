use super::{new_id, Config, MediaAnimation};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use ts_rs::TS;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "config.ts")]
pub enum RouletteDirection {
    #[default]
    Right,
    Left,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export, export_to = "config.ts")]
pub struct RouletteCell {
    pub id: String,
    pub text: String,
    // inherit, none, встроенный рисунок либо media:<имя файла>.
    pub art: String,
    pub enabled: bool,
    pub weight: u32,
    pub hide_text: bool,
    pub cover: bool,
}
impl Default for RouletteCell {
    fn default() -> Self {
        Self {
            id: new_id("cell"),
            text: String::new(),
            art: "inherit".into(),
            enabled: true,
            weight: 1,
            hide_text: false,
            cover: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export, export_to = "config.ts")]
pub struct RouletteSound {
    pub effect: String,
    pub volume: u8,
}
impl Default for RouletteSound {
    fn default() -> Self {
        Self {
            effect: "off".into(),
            volume: 45,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[serde(default, rename_all = "camelCase")]
#[ts(export, export_to = "config.ts")]
pub struct Roulette {
    pub id: String,
    pub name: String,
    pub overlay_id: String,
    pub skin: String,
    pub common: String,
    pub pin: String,
    // Семейство CSS или media:<имя импортированного шрифта>.
    pub cell_font: String,
    pub result_font: String,
    pub direction: RouletteDirection,
    // Угол касательной у правого края ленты в градусах.
    pub tilt: i16,
    pub duration: u8,
    pub hold: u8,
    pub delay: u8,
    pub animation: MediaAnimation,
    pub equal: bool,
    pub show_odds: bool,
    pub cells: Vec<RouletteCell>,
    pub volume: u8,
    pub muted: bool,
    pub background: RouletteSound,
    pub tick: RouletteSound,
    pub finish: RouletteSound,
}
impl Default for Roulette {
    fn default() -> Self {
        Self {
            id: new_id("roulette"),
            name: "Рулетка".into(),
            overlay_id: String::new(),
            skin: "clean".into(),
            common: "none".into(),
            pin: "theme".into(),
            cell_font: "\"Jost\", sans-serif".into(),
            result_font: "\"Jost\", sans-serif".into(),
            direction: RouletteDirection::Right,
            tilt: 0,
            duration: 6,
            hold: 3,
            delay: 0,
            animation: MediaAnimation::default(),
            equal: true,
            show_odds: false,
            cells: vec![],
            volume: 50,
            muted: false,
            background: Default::default(),
            tick: Default::default(),
            finish: Default::default(),
        }
    }
}

impl Roulette {
    pub fn normalize(&mut self) {
        if self.id.is_empty() {
            self.id = new_id("roulette");
        }
        if !matches!(self.skin.as_str(), "clean" | "bloom" | "circuit" | "gala") {
            self.skin = "clean".into();
        }
        self.tilt = self.tilt.clamp(-35, 35);
        self.hold = self.hold.clamp(1, 15);
        self.delay = self.delay.min(10);
        self.duration = self.duration.clamp(1, 15);
        let a = &mut self.animation;
        if !matches!(
            a.enter.as_str(),
            "none"
                | "fadeIn"
                | "fadeInLeft"
                | "fadeInRight"
                | "fadeInTop"
                | "fadeInBottom"
                | "scaleIn"
        ) {
            a.enter = "none".into();
        }
        if !matches!(
            a.exit.as_str(),
            "none"
                | "fadeOut"
                | "fadeOutLeft"
                | "fadeOutRight"
                | "fadeOutTop"
                | "fadeOutBottom"
                | "scaleOut"
        ) {
            a.exit = "none".into();
        }
        a.enter_duration = a.enter_duration.clamp(0.1, 2.0);
        a.exit_duration = a.exit_duration.clamp(0.1, 2.0);
        self.volume = self.volume.min(100);
        for sound in [&mut self.background, &mut self.tick, &mut self.finish] {
            sound.volume = sound.volume.min(100);
        }
        let mut ids = HashSet::new();
        for cell in &mut self.cells {
            if cell.id.is_empty() || !ids.insert(cell.id.clone()) {
                cell.id = new_id("cell");
            }
            cell.weight = cell.weight.clamp(1, 10_000);
        }
    }

    /// От команды rouletteStart до конца выхода. Задержка проходит до подготовки оверлея.
    pub fn playback_ms(&self) -> u64 {
        let a = &self.animation;
        let effect_ms = |name: &str, seconds: f32| {
            if name == "none" {
                0
            } else {
                (seconds * 1000.0).round() as u64
            }
        };
        (u64::from(self.duration) + u64::from(self.hold)) * 1000
            + effect_ms(&a.enter, a.enter_duration)
            + effect_ms(&a.exit, a.exit_duration)
    }

    pub fn check(&self) -> Result<(), String> {
        if self.cells.iter().filter(|c| c.enabled).count() < 2 {
            return Err("Включите хотя бы две ячейки.".into());
        }
        for cell in self.cells.iter().filter(|c| c.enabled) {
            let art = if cell.art == "inherit" {
                &self.common
            } else {
                &cell.art
            };
            if cell.text.trim().is_empty() || (cell.hide_text && (art.is_empty() || art == "none"))
            {
                return Err(
                    "Укажите текст результата и картинку для ячеек со скрытой подписью.".into(),
                );
            }
        }
        Ok(())
    }

    pub fn media(&self) -> impl Iterator<Item = &str> {
        [
            &self.common,
            &self.pin,
            &self.cell_font,
            &self.result_font,
            &self.background.effect,
            &self.tick.effect,
            &self.finish.effect,
        ]
        .into_iter()
        .chain(self.cells.iter().map(|c| &c.art))
        .filter_map(|s| s.strip_prefix("media:"))
    }

    pub fn rename_media(&mut self, old: &str, new: &str) -> usize {
        let mut n = 0;
        for s in [
            &mut self.common,
            &mut self.pin,
            &mut self.cell_font,
            &mut self.result_font,
            &mut self.background.effect,
            &mut self.tick.effect,
            &mut self.finish.effect,
        ]
        .into_iter()
        .chain(self.cells.iter_mut().map(|c| &mut c.art))
        {
            if s.strip_prefix("media:") == Some(old) {
                *s = format!("media:{new}");
                n += 1;
            }
        }
        n
    }
}

impl Config {
    pub(super) fn normalize_roulettes(&mut self) {
        let mut ids = HashSet::new();
        for r in &mut self.roulettes {
            r.normalize();
            if !ids.insert(r.id.clone()) {
                r.id = new_id("roulette");
            }
            if !self.overlays.iter().any(|o| o.id == r.overlay_id) {
                r.overlay_id.clear();
            }
        }
        let mut linked = HashSet::new();
        for reward in &mut self.rewards {
            if !reward.roulette_id.is_empty()
                && (!ids.contains(&reward.roulette_id)
                    || !linked.insert(reward.roulette_id.clone()))
            {
                reward.roulette_id.clear();
                if !reward.response.media.enabled {
                    reward.refund_if_unavailable = false;
                }
                if !reward.response.chat.enabled && !reward.response.media.enabled {
                    reward.enabled = false;
                }
            }
            if reward.roulette_id.is_empty() {
                reward.roulette_confirm = false;
            }
        }
    }
}
