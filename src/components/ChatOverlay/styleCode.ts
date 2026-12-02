import type { ChatStyle, StyleCode } from "../../api";

export const files = [
  ["frame", "frame.html", "Рамка", "html"], ["html", "row.html", "Строка", "html"],
  ["css", "style.css", "CSS", "css"], ["js", "script.js", "JavaScript", "javascript"],
] as const;

export const blankCode: StyleCode = {
  frame: "",
  html: '<div class="line">\n  <span data-slot="event"></span>\n  <span data-slot="reply"></span>\n  <time data-slot="time"></time> <span data-slot="badges"></span><b data-slot="name"></b>\n  <span data-slot="message"></span>\n</div>',
  css: "#chat { background: rgb(16 18 24 / 65%); }\n#chat[data-clear-canvas=true] { background: transparent; }\n.line { padding: .25em .5em; font-size: var(--font-size); }\n[data-slot=name] { color: var(--nick-light); }\n[data-slot=reply], [data-slot=event] { display: block; }",
  js: "",
};

const marker = String.fromCharCode(96);
export function formatCode(style: ChatStyle, request = ""): string {
  const blocks = files.map(([key, name, , lang]) => {
    const fence = marker.repeat(Math.max(3, ...Array.from(style.code[key].matchAll(/`+/g), m => m[0].length + 1)));
    return ["### " + name, fence + lang, style.code[key], fence].join("\n");
  }).join("\n\n");
  if (!request.trim()) return blocks;
  const wishes = request.trim().split(/\r\n?|\n/).map(line => "> " + line).join("\n");
  const intro = [
    "Доработай стиль чат-оверлея SignoreBot «" + style.name + "» по моим пожеланиям.",
    wishes,
    "Верни четыре полных блока с теми же именами файлов и заголовками, включая пустые файлы.",
    "frame.html оформляет #chat. Если рамка нужна, оставь в ней пустой <div data-slot=\"log\"></div>. Доступны также title и count.",
    "row.html содержит один корневой элемент с пустым дочерним data-slot=\"message\". Также доступны name, badges, time, reply, event.",
    "В HTML используй class и data-slot. Для декора рамки доступны data-ornament и aria-hidden=\"true\". Данные зрителей подставляет SignoreBot.",
    "CSS управляет #chat, #log, .arriving, .mention.to-host и [data-kind]. Размер текста задаёт --font-size, цвета — --nick, --frame-accent и --frame-accent-2.",
    "В JS слушай события document chat:row (detail.row и detail.entry) и chat:layout (detail.rows). Внешние скрипты и сетевые запросы недоступны.",
    "Параметры оформления: " + JSON.stringify(Object.fromEntries(Object.entries(style.settings).filter(([key]) => key !== "mutedLogins"))),
  ];
  return [...intro, blocks].join("\n\n");
}

export function parseCode(text: string): StyleCode {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const parts: Partial<StyleCode> = {};
  for (let i = 0; i < lines.length; i++) {
    const file = files.find(([, name]) => lines[i].trim() === "### " + name);
    if (!file) continue;
    const [key, name] = file;
    if (key in parts) throw Error("Блок " + name + " встречается дважды.");
    while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
    const fence = /^(`{3,})[\w-]*\s*$/.exec(lines[++i] || "")?.[1];
    if (!fence) throw Error("Добавьте блок кода после " + name + ".");
    const start = ++i;
    while (i < lines.length && lines[i].trimEnd() !== fence) i++;
    if (i === lines.length) throw Error("Завершите блок " + name + ".");
    parts[key] = lines.slice(start, i).join("\n");
  }
  for (const [key, name] of files) if (!(key in parts)) throw Error("В ответе отсутствует блок " + name + ".");
  return parts as StyleCode;
}
