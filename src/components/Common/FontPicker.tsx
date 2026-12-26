// В WebKit нативные <option> игнорируют font-family. В этом списке можно
// сравнить гарнитуры на одних и тех же буквах ещё до выбора.
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { errText, type MediaFile } from "../../api";
import { FONT_FAMILIES } from "../../api/fonts.generated";
import Icon from "../Icon";
import { NOTIFICATION_TYPES, useNotification } from "../Notification";
import Tooltip from "../Tooltip";
import { pickAndImport } from "./mediaFiles";
import "./FontPicker.css";

const options = [
  ...FONT_FAMILIES,
  { value: "name", label: "Свой вариант" },
  { value: "file", label: "Из файла" },
];

function readFont(value: string) {
  const file = value.startsWith("media:") ? value.slice(6) : "";
  // В старых реакциях встречаются одинарные кавычки, в рулетках двойные.
  const family = value.trim().replace(/,\s*sans-serif$/i, "").replace(/^["']|["']$/g, "").replace(/\\(["\\])/g, "$1");
  const preset = FONT_FAMILIES.find((f) => f.label.toLowerCase() === family.toLowerCase());
  return { value, restore: value, choice: file ? "file" : preset?.value ?? "name", file, name: file || preset ? "" : family };
}

function FontList({ id, label, choice, choose, disabled }: {
  id: string;
  label: string;
  choice: string;
  choose: (value: string) => void;
  disabled: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const selected = options.findIndex((f) => f.value === choice);
  const open = cursor !== null;
  const listId = id + "-list";

  // Включая редактор внутри прокручиваемого модального окна.
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = button.current!, list = menu.current!;
    const place = () => {
      const r = trigger.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const up = below < 340 && above > below;
      const width = Math.min(window.innerWidth - 16, Math.max(r.width, 390));
      Object.assign(list.style, {
        left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) + "px",
        width: width + "px",
        maxHeight: Math.min(340, up ? above : below) + "px",
        top: up ? "auto" : r.bottom + 4 + "px",
        bottom: up ? window.innerHeight - r.top + 4 + "px" : "auto",
      });
    };
    place();
    trigger.focus({ preventScroll: true });
    const close = (e: PointerEvent) => {
      if (!trigger.contains(e.target as Node) && !list.contains(e.target as Node)) setCursor(null);
    };
    document.addEventListener("pointerdown", close);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (cursor !== null) document.getElementById(listId + cursor)?.scrollIntoView({ block: "nearest" });
  }, [cursor, listId]);

  const select = (i: number) => {
    setCursor(null);
    choose(options[i].value);
  };
  const keyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      setCursor(Math.max(0, Math.min(options.length - 1, (cursor ?? selected) + step)));
    } else if (e.key === "Home") setCursor(0);
    else if (e.key === "End") setCursor(options.length - 1);
    else if (open && e.key === "Escape") setCursor(null);
    else if (open && (e.key === "Enter" || e.key === " ")) select(cursor);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const items = open ? options.map((f, i) => (
    <li key={f.value} id={listId + i} role="option" aria-selected={i === selected}
      className={"font-picker-item" + (cursor === i ? " focused" : "")}
      style={{ fontFamily: FONT_FAMILIES[i]?.value }} onClick={() => select(i)}>
      {i < FONT_FAMILIES.length ? (
        <>
          <span>{f.label}</span>
          <span className="font-picker-sample">Съешь ещё этих мягких булок 0123</span>
        </>
      ) : (
        <span className="font-picker-extra"><Icon name={f.value === "name" ? "input" : "upload"} />{f.label}</span>
      )}
      {i === selected && <Icon name="check" />}
    </li>
  )) : [];
  return (
    <>
      <button type="button" ref={button} id={id} role="combobox" aria-expanded={open} aria-haspopup="listbox"
        aria-controls={open ? listId : undefined} aria-activedescendant={open ? listId + cursor : undefined}
        disabled={disabled} className="font-picker-current" onClick={() => setCursor(open ? null : selected)}
        onKeyDown={keyDown} onBlur={() => setCursor(null)}>
        <span style={{ fontFamily: FONT_FAMILIES[selected]?.value }}>{options[selected].label}</span>
        <Icon name="chevron-down" className="font-picker-arrow" />
      </button>
      {open && createPortal(
        <div ref={menu} className="font-picker-list" id={listId} role="listbox" aria-label={label}
          onMouseDown={(e) => e.preventDefault()}>
          <ul role="presentation" className="font-picker-presets">{items.slice(0, FONT_FAMILIES.length)}</ul>
          <ul role="presentation" className="font-picker-actions">{items.slice(FONT_FAMILIES.length)}</ul>
        </div>,
        document.body,
      )}
    </>
  );
}

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  files: MediaFile[];
  reload: () => Promise<void>;
};

export default function FontPicker({ label, value, onChange, files, reload }: Props) {
  const id = useId();
  const { showNotification } = useNotification();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(() => readFont(value));
  const current = draft.value === value ? draft : readFont(value);
  const { choice, name, file } = current;
  const fonts = files.filter((f) => f.kind === "font");
  const missing = !!file && !fonts.some((f) => f.name === file);

  // Пока пользователь не ввёл имя или отменил диалог, остаётся прежний
  // шрифт. При переключении запоминаем оба варианта отдельно для каждого поля.
  const choose = (next: string, text = name, filename = file) => {
    const restore = choice === "name" ? current.restore : value;
    let font = value;
    if (next === "name") {
      font = text.trim() ? JSON.stringify(text.trim()) + ", sans-serif" : restore;
    } else if (next === "file") {
      if (filename) font = "media:" + filename;
    } else font = next;
    setDraft({ value: font, restore, choice: next, name: text, file: filename });
    if (font !== value) onChange(font);
  };
  const upload = async () => {
    setBusy(true);
    try {
      const [added] = await pickAndImport("font", showNotification);
      if (added) {
        choose("file", name, added.name);
        await reload();
      }
    } catch (e) {
      showNotification(errText(e), NOTIFICATION_TYPES.ERROR);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="font-picker">
      <div className="font-picker-label">
        <label htmlFor={id}>{label}</label>
        <Tooltip text="«Свой вариант» ищет шрифт по системному имени. Если в OBS его нет, выберите «Из файла». Подойдут TTF, OTF, WOFF и WOFF2 до 32 МБ. Для отсутствующих букв используется Jost." />
      </div>
      <div className="font-picker-row">
        <FontList id={id} label={label} choice={choice} choose={choose} disabled={busy} />
        {choice === "name" && (
          <input type="text" aria-label={label + " по имени"} placeholder="Например, DejaVu Sans"
            value={name} onChange={(e) => choose("name", e.target.value)} />
        )}
        {choice === "file" && (
          <>
            {(fonts.length > 0 || file) && (
              <select aria-label={label + " из файла"} value={file} disabled={busy}
                onChange={(e) => choose("file", name, e.target.value)}>
                <option value="" disabled>Из «Медиа»</option>
                {missing && <option value={file} disabled>{file} (нет файла)</option>}
                {fonts.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
              </select>
            )}
            <button type="button" className="font-picker-upload" disabled={busy} onClick={upload}>
              <Icon name="upload" />{busy ? "Загрузка…" : "Выбрать файл"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
