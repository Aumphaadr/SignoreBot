import type { Roulette, RouletteCell, RouletteSound } from "../../api";
import { newId } from "../../api/defaults";
import { ICONS, type IconName } from "../Icon/icons";
import "../../../src-tauri/overlay/fonts.js";
import "../../../src-tauri/overlay/roulette/art.js";
import "../../../src-tauri/overlay/roulette/sound.js";
import "../../../src-tauri/overlay/roulette/player.js";
import css from "../../../src-tauri/overlay/roulette/style.css?raw";
import symbols from "../../../src-tauri/overlay/roulette/symbols.json";

export type Url = (name: string) => string;
export const defaultFont = '"Jost", sans-serif';
export type Track = "background" | "tick" | "finish";
interface Sound {
  audition(r: Roulette, track: Track, done: (ok: boolean) => void): void;
  setVolume(r: Roulette, track: Track): void;
  stop(): void;
  dispose(): void;
}
interface Player {
  fontFailed: boolean;
  prepare(r: Roulette, withSound: boolean, strict?: boolean, showLabel?: boolean): Promise<void>;
  play(id: string, elapsed: number, withSound: boolean, source: string, onPhase: (phase: string) => void): void;
  dispose(): void;
}
type Skin = { name: string; card: string; pin: string; hue: string; tone: string; finish: string };
interface Kit {
  Player: new (host: HTMLElement, url: Url) => Player;
  Sound: new (url: Url) => Sound;
  skins: Record<string, Skin>;
  names: Record<string, string>;
  configure(css: string, icons: Record<string, string>): void;
  illustration(id: string): string;
  chance(r: Roulette, c: RouletteCell): number;
  percentage(p: number): string;
  pinId(r: Roulette): string;
  pictureId(r: Roulette, c: RouletteCell): string;
  sample(host: HTMLElement, r: Roulette, c: RouletteCell, url: Url): () => void;
}

export const kit = (globalThis as typeof globalThis & { SignoreRoulette: Kit }).SignoreRoulette;
kit.configure(
  css,
  Object.fromEntries(
    Object.keys(symbols).map((id) => {
      const [viewBox, body] = ICONS[id as IconName];
      return [id, `<svg viewBox="${viewBox}" aria-hidden="true">${body}</svg>`];
    }),
  ),
);
export const artNames: Record<string, string> = { ...kit.names, ...symbols };
export const soundNames: Record<Track, string> = { background: "Пока крутится", tick: "На стыке ячеек", finish: "При остановке" };
export const effects: Record<Track, Record<string, string>> = {
  background: { off: "Без фона", air: "Шелест", wheel: "Шорох колеса" },
  tick: { off: "Без щелчков", soft: "Тихий щелчок", button: "Кнопка", wood: "Дерево" },
  finish: { off: "Без сигнала", bubble: "Пузырёк", signal: "Импульс", glass: "Стекло" },
};
export const packs: Record<string, [string, string, [string, string, number][]]> = {
  bloom: [
    "Чайная пауза",
    "Лёгкие задания для общения с чатом",
    [
      ["Покажи котика", "cat", 4],
      ["Сделай глоток чая", "cup", 4],
      ["Скажи комплимент чату", "heart", 3],
      ["Говори шёпотом одну минуту", "mic", 2],
      ["Расскажи смешную историю", "message-dots", 2],
      ["Загадай желание", "star", 1],
    ],
  ],
  circuit: [
    "Игровой вечер",
    "Челленджи на следующий раунд",
    [
      ["Чат выбирает героя", "pad", 3],
      ["Раунд без карты", "crosshair", 3],
      ["Только ближний бой", "sword", 2],
      ["Играй как робот", "robot", 1],
      ["Случайный класс", "dice", 4],
      ["Новая тактика", "lightning", 2],
    ],
  ],
  gala: [
    "Большая сцена",
    "Импровизации по просьбе зрителей",
    [
      ["Король чата на минуту", "crown", 1],
      ["Придумай историю по трём словам", "book-open", 4],
      ["Озвучь трейлер стрима", "clapperboard", 3],
      ["Покажи фокус", "wand-sparkles", 2],
      ["Торжественная речь", "mic", 4],
      ["Станцуй победный танец", "party-popper", 2],
    ],
  ],
  clean: [
    "План эфира",
    "Равные шансы для следующей активности",
    [
      ["Вопросы из чата", "message-dots", 1],
      ["Рисуем вместе", "palette", 1],
      ["Выбираем игру", "pad", 1],
      ["Перерыв на чай", "cup", 1],
      ["Разбираем клипы", "clapperboard", 1],
      ["Делимся идеями", "bulb", 1],
    ],
  ],
  blank: ["С нуля", "Чистая лента для своих ячеек", []],
};

export function makeCell(text = "", art = "inherit", weight = 1): RouletteCell {
  return { id: newId("cell"), text, art, weight, enabled: true, hideText: false, cover: false };
}

export function create(pack: string, name: string, overlayId: string): Roulette {
  const skin = pack === "blank" ? "clean" : pack;
  const theme = kit.skins[skin];
  const sound = (effect: string, volume: number): RouletteSound => ({ effect, volume });
  return {
    id: newId("roulette"),
    name,
    overlayId,
    skin,
    common: "none",
    pin: "theme",
    cellFont: defaultFont,
    resultFont: defaultFont,
    direction: "right",
    tilt: 0,
    duration: 6,
    hold: 3,
    delay: 0,
    animation: { enter: "fadeIn", exit: "fadeOut", enterDuration: 0.5, exitDuration: 0.5 },
    showOdds: false,
    equal: skin === "clean",
    cells: packs[pack][2].map((args) => makeCell(...args)),
    volume: 50,
    muted: false,
    background: sound("off", 30),
    tick: sound(theme.tone, 47),
    finish: sound(theme.finish, 55),
  };
}

export function copyRoulette(r: Roulette, name: string): Roulette {
  return { ...r, id: newId("roulette"), name, cells: r.cells.map((c) => ({ ...c, id: newId("cell") })) };
}

export function issue(r: Roulette) {
  const cells = r.cells.filter((c) => c.enabled);
  if (cells.length < 2) return "Включите хотя бы две ячейки.";
  if (cells.some((c) => !c.text.trim() || (c.hideText && kit.pictureId(r, c) === "none")))
    return "Проверьте подписи и картинки ячеек.";
  return "";
}

// Только для локальной пробы. В эфире итог определяет Rust.
export function probe(r: Roulette) {
  const cells = r.cells.filter((c) => c.enabled);
  let p = Math.random() * 100;
  return cells.find((c) => (p -= kit.chance(r, c)) < 0) ?? cells[cells.length - 1];
}
