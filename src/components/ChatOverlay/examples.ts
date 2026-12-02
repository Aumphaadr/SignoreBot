// Время воспроизводимо, имена и сообщения вымышлены.
import { ICONS, type IconName } from "../Icon/icons";
import pulseGif from "./pulse.gif?inline";
import pulseStill from "./pulse.png?inline";
import type { ChatStyle } from "../../api";

type Fragment = { type: string; text: string; asset?: string; userId?: string; toHost?: boolean };
type Reply = { parentId: string; name: string; text: string; userId: string };
type Person = keyof typeof people;
type Row = { id: string; user: typeof people[Person]; kind: string; label: string; reply: Reply | null; fragments: Fragment[] };
export type DemoRow = Row & { timestamp: number; toHost: boolean };
const people = {
  fox: { id: "11", login: "teal_fox", name: "ЧайнаяЛиса", color: "#ff906b", badges: [{ asset: "sub", label: "Подписчик" }] },
  nord: { id: "12", login: "nordlight", name: "NordLight", color: "#73d9ed", badges: [{ asset: "mod", label: "Модератор" }] },
  mira: { id: "13", login: "mira", name: "Mira", color: "#c89dff", badges: [{ asset: "vip", label: "VIP" }] },
  host: { id: "14", login: "vega", name: "Вега", color: "#e5c266", badges: [{ asset: "host", label: "Стример" }] },
  quiet: { id: "15", login: "long_traveller", name: "ОченьДлинныйНикПутешественника", color: "#302747", badges: [] }
};
const txt = (text: string) => ({ type: "text", text });
const at = (who: Person) => ({ type: "mention", text: "@" + people[who].name, userId: people[who].id, toHost: who === "host" });
const star = { type: "emote", text: "Star", asset: "star" };
const pulse = { type: "gif", text: "Сердце (GIF)", asset: "pulse" };
function line(id: string, who: Person, content: string | Fragment[], other: Partial<Row> = {}): Row {
  return { id, user: people[who], kind: "message", label: "", reply: null, fragments: typeof content === "string" ? [txt(content)] : content, ...other };
}
const quote = (id: string, name: string, text: string, userId: string) => ({ parentId: id, name, text, userId });
const examples = {
  conversation: [
    line("a", "nord", "Кажется, мы нашли нужную тропу."),
    line("b", "fox", "Вижу огни у реки!"),
    line("c", "fox", [txt("И мост ещё цел "), star]),
    line("d", "mira", [at("host"), txt(", пойдём через мост?")], { reply: quote("b", "ЧайнаяЛиса", "Вижу огни у реки!", "11") }),
    line("e", "host", "Пойдём. Только фонарь захватим."),
    line("f", "host", [txt("Мой уже заряжен "), star])
  ],
  images: [
    line("i1", "mira", [star, star, star]),
    line("i2", "fox", [txt("Ловите "), pulse]),
    line("i3", "nord", [at("mira"), txt(", привет! "), at("host"), txt(", твой ход.")]),
    line("i4", "mira", [txt("Когда картинки нет, остаётся имя: "), { type: "emote", text: "TeaTime", asset: "missing" }])
  ],
  events: [
    line("e1", "fox", [], { kind: "follow", label: "Новый фолловер" }),
    line("e2", "mira", "Вот и полгода вместе!", { kind: "subscription", label: "Подписка · 6 месяцев" }),
    line("e3", "nord", [], { kind: "raid", label: "Рейд · 24 зрителя" }),
    line("e4", "fox", [], { kind: "streak", label: "Серия просмотров · 10 эфиров" }),
    line("e5", "mira", [], { kind: "reward", label: "Награда · Чайная пауза · 500 баллов" }),
    line("e6", "nord", "За здоровье стримера!", { kind: "reward", label: "Награда · Тост · 700 баллов" })
  ],
  moderation: [
    line("p", "nord", "Запоминаем пароль от ворот."),
    line("q", "mira", "Спасибо, записала!", { reply: quote("p", "NordLight", "Запоминаем пароль от ворот.", "12") }),
    line("r", "mira", "Уже у ворот."),
    line("s", "fox", "Я догоню."),
    line("t", "fox", "Вот и я.")
  ],
  long: [
    line("l1", "quiet", "МеждународнаяГильдияИсследователейЗаброшенныхБашен".repeat(3)),
    line("l2", "nord", "Если попасть на мост до заката, мы успеем осмотреть оба берега.\nА фонарь действительно пригодился."),
    line("l3", "mira", "В чате можно написать <чай> & <кофе> — скобки и амперсанд видны как текст."),
    line("l4", "fox", "!расписание")
  ],
  "limit-prose": [
    line("prose-500", "fox", [
      "Нашёл в записях дорогу к старому маяку. Сразу за мостом сверни к реке: на карте там пусто, но у воды стоит лодка с зелёным фонарём.",
      "Мы вчера добрались туда под дождём и почти прошли мимо. Если подняться на нос и оглянуться, в скале видно узкое окно.",
      "За ним лежит ключ от верхней двери, а рядом записка смотрителя. Мне понравилось, что подсказку можно заметить с обоих берегов,",
      "даже если прийти к башне с другой стороны. Когда вернёшься на тропу, посмотри на маяк: наверху уже горит свет. Береги себя!"
    ].join(" "))
  ],
  "limit-word": [
    line("word-500", "quiet", "СосноваяТропа".repeat(40).slice(0, 495) + "Финиш")
  ],
  "limit-reply": [
    line("bridge", "host", "Как думаете, зачем маяк мигнул дважды?"),
    line("bridge-reply", "mira", [
      at("host"), txt([
        ", заметила ещё одну вещь про старый мост. Пока вы спорили, на каком берегу оставить лодку, фонарь у воды мигнул дважды.",
        "На записи хорошо видно, что в первый раз огонёк отражается в окне башни, а во второй его закрывает чья-то тень.",
        "Можно на обратном пути остановиться у перил и посмотреть туда вместе? Мне любопытно, меняется ли отражение,",
        "если пройти этот участок с зажжённым факелом. Вот тебе путеводная звезда "
      ].join(" ")), star, txt(" на случай, если туман снова закроет берег. Я подожду у причала до рассвета!")
    ], { reply: quote("bridge", "Вега", "Как думаете, зачем маяк мигнул дважды?", "14") })
  ]
};
const extras: [Person, string | Fragment[]][] = [
  ["fox", "Слышите колокольчик?"], ["fox", "Это на другом берегу."],
  ["mira", [at("host"), txt(", покажи карту.")]], ["nord", "!маршрут"],
  ["host", [txt("Добрались! "), star]]
];

export type Scenario = keyof typeof examples;
export const scenarios: Record<Scenario, string> = {
  conversation: "Разговор и реплаи", images: "Значки, эмоуты и GIF", events: "События Twitch",
  moderation: "Ответы в ветке", long: "Длинные ники и команды", "limit-prose": "Сообщение в 500 символов",
  "limit-word": "500 символов без пробелов", "limit-reply": "Длинный реплай с эмоутом",
};

export function demoRows(scenario: Scenario, now: number): DemoRow[] {
  return examples[scenario].map((row, i, rows) => timed(row, now - (rows.length - 1 - i) * 650));
}
export function extraRow(n: number): DemoRow {
  const [who, content] = extras[n % extras.length];
  return timed(line("extra-" + n, who, content), Date.now());
}
function timed(row: Row, timestamp: number): DemoRow {
  return { ...row, timestamp, toHost: row.reply?.userId === people.host.id || row.fragments.some(f => f.toHost) };
}
export function filterDemo(rows: DemoRow[], settings: ChatStyle["settings"]): DemoRow[] {
  const muted = new Set(String(settings.mutedLogins || "").toLowerCase().split(/[\s,]+/).map(s => s.replace(/^@/, "")));
  const hidden = new Set(rows.filter(r => muted.has(r.user.login) || (settings.events === false && r.kind !== "message") ||
    (settings.hideCommands && r.fragments.map(f => f.text).join("").trimStart().startsWith("!"))).map(r => r.id));
  return rows.filter(r => !hidden.has(r.id)).map(r => r.reply && hidden.has(r.reply.parentId) ?
    { ...r, reply: null, toHost: r.fragments.some(f => f.toHost) } : r);
}
function badge(icon: IconName, background: string, color = "white") {
  const inner = ICONS[icon][1].replace(/currentColor/g, color);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="5" fill="' + background + '"/><g transform="translate(4 4)">' + inner + '</g></svg>';
  return { image: "data:image/svg+xml," + encodeURIComponent(svg) };
}
export const demoAssets = {
  sub: badge("star", "#7d43c3"), mod: badge("sword", "#27865b"), vip: badge("gem", "#a73f84"),
  host: badge("radio-tower", "#b54344"), star: badge("star", "#714788", "#ffd77a"),
  pulse: { image: pulseGif, still: pulseStill },
};
