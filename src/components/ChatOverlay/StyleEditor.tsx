import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText, type ChatStyle, type Overlay, type StyleCode, type StyleValue } from "../../api";
import { demoAssets, demoRows, filterDemo, type Scenario } from "./examples";
import Icon from "../Icon";
import Modal from "../Common/Modal";
import Tooltip from "../Tooltip";
import CopyCodeDialog from "./CopyCodeDialog";
import { NOTIFICATION_TYPES, useNotification } from "../Notification";
import Preview from "./Preview";
import type { Size } from "./layer";
import { files, parseCode } from "./styleCode";

function Toggle({ label, value, change }: {label: string; value: boolean; change: (v: boolean) => void}) {
  return <label className="co-toggle"><span className="toggle-switch"><input type="checkbox" checked={value} onChange={e => change(e.target.checked)} /><span className="toggle-slider" /></span>{label}</label>;
}
function NumberOption({ label, hint, value, min, max, change }: {
  label: string; hint?: string; value: number; min: number; max: number; change: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const edit = (next: string) => {
    setText(next);
    const n = Number(next);
    if (next && Number.isInteger(n) && n >= min && n <= max && n !== value) change(n);
  };
  return <label><span>{label}{hint && <Tooltip text={hint} />}</span><input type="number" min={min} max={max} value={text} onChange={e => edit(e.target.value)}
    onBlur={() => {
      const n = text && Number.isFinite(Number(text)) ? Math.max(min, Math.min(max, Math.round(Number(text)))) : value;
      setText(String(n));
      if (n !== value) change(n);
    }} /></label>;
}
function Settings({ style, change }: { style: ChatStyle; change: (key: string, value: StyleValue) => void }) {
  const opts = style.settings;
  const number = (key: string, label: string, min: number, max: number, hint?: string) => <NumberOption key={key}
    label={label} hint={hint} value={Number(opts[key] ?? min)} min={min} max={max} change={n => change(key, n)} />;
  const toggle = (key: string, label: string) => <Toggle key={key} label={label} value={Boolean(opts[key])} change={v => change(key, v)} />;
  return <div className="co-options">
    <div className="co-fields">{number("fontPx", "Размер шрифта, px", 8, 120)}{number("maxRows", "Реплик в ленте", 1, 100)}
      {number("delay", "Задержка показа, с", 0, 3600, "Реплика появится на оверлее через указанное время. До этого модератор успеет убрать её с эфира.")}
      {number("ttl", "Скрыть через, с (0 — всегда видно)", 0, 86400)}</div>
    <div className="co-toggles">{toggle("badges", "Значки зрителей")}{toggle("time", "Время сообщений")}{toggle("events", "События Twitch")}
      {toggle("motion", "Анимация")}{toggle("clearCanvas", "Прозрачная подложка")}{toggle("hideCommands", "Скрыть команды с !")}</div>
    <label>Скрыть сообщения от ников<input value={String(opts.mutedLogins ?? "")} placeholder="Ники через запятую" onChange={e => change("mutedLogins", e.target.value)} /></label>
    {style.code.frame.trim() && <>
      <label>Заголовок рамки<input value={String(opts.frameTitle ?? "")} onChange={e => change("frameTitle", e.target.value)} /></label>
      <div className="co-fields">{(["frameAccent", "frameAccent2"] as const).map((key, i) => <label key={key}>{i ? "Дополнительный цвет" : "Основной цвет"}<input type="color" value={String(opts[key])} onChange={e => change(key, e.target.value)} /></label>)}</div>
      {toggle("ornaments", "Украшения рамки")}
    </>}
    {style.controls.map(c => Object.keys(c.choices).length ? <label key={c.key}>{c.label}<select value={String(opts[c.key])} onChange={e => change(c.key, e.target.value)}>
      {Object.entries(c.choices).map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select></label>
      : c.min !== null && c.max !== null ? number(c.key, c.label, c.min, c.max) : toggle(c.key, c.label))}
  </div>;
}

export default function StyleEditor({ initial, editable, creating, initialSize, target, port, onSave, onClose, assign, duplicate }: {
  initial: ChatStyle; editable: boolean; creating: boolean; initialSize: Size; target?: Overlay; port: number;
  onSave: (s: ChatStyle, apply?: Size) => void; onClose: () => void; assign: (s: ChatStyle, size: Size) => void;
  duplicate: (s: ChatStyle) => void;
}) {
  const { showConfirm, showNotification } = useNotification();
  const [width, setWidth] = useState(String(initialSize.width)), [height, setHeight] = useState(String(initialSize.height));
  const size = { width: Number(width), height: Number(height) };
  const validSize = Object.values(size).every(n => Number.isInteger(n) && n > 0 && n <= 8192);
  const [testUntil, setTestUntil] = useState(0), [sending, setSending] = useState(false);
  useEffect(() => {
    if (!testUntil) return;
    const timer = setTimeout(() => setTestUntil(0), Math.max(0, testUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [testUntil]);
  const [draft, setDraft] = useState(initial);
  const [copyOpen, setCopyOpen] = useState(false);
  const copyButton = useRef<HTMLButtonElement>(null);
  const closeCopy = () => {
    setCopyOpen(false);
    requestAnimationFrame(() => copyButton.current?.focus({ preventScroll: true }));
  };
  const [tab, setTab] = useState<keyof StyleCode | "settings" | "paste">(editable ? "settings" : "html");
  const [paste, setPaste] = useState(""), [problem, setProblem] = useState("");
  const [validated, setValidated] = useState<ChatStyle | null>(null);
  const validity = useCallback((s: ChatStyle, valid: boolean) => setValidated(valid ? s : null), []);
  const close = () => {
    if (editable && (draft !== initial || paste)) showConfirm("Закрыть редактор и отбросить несохранённые изменения?", onClose);
    else onClose();
  };
  const importCode = () => {
    try {
      const code = parseCode(paste);
      setDraft({ ...draft, code }); setPaste(""); setProblem(""); setTab("css");
    } catch (e) { setProblem((e as Error).message); }
  };
  const canSave = Boolean(draft.name.trim()) && validated === draft && !paste;
  const tryInObs = async (scenario: Scenario) => {
    if (!target || sending) return;
    setSending(true);
    try {
      if (testUntil) {
        await api.chatOverlayTest(target.id, null);
        setTestUntil(0);
      } else {
        const rows = filterDemo(demoRows(scenario, Date.now()), draft.settings);
        await api.chatOverlayTest(target.id, { style: draft, ...size, rows, assets: demoAssets });
        setTestUntil(Date.now() + 12000);
      }
    } catch (e) { showNotification(errText(e), NOTIFICATION_TYPES.WARNING, 5000); }
    finally { setSending(false); }
  };
  return <><Modal isOpen suspended={copyOpen} onClose={close} title={creating ? "Новый пресет" : editable ? "Редактирование пресета" : initial.name} size="xlarge">
    <div className="co-editor">
      {editable && <label>Название стиля<input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>}
      <div className="co-bar co-dimensions"><h3>Предпросмотр <Tooltip text="Ширина и высота задают размер чата в пикселях внутри источника OBS. В этом окне виджет уменьшен, если он целиком не помещается." /></h3>
        <label>Ширина, px<input type="number" min="1" max="8192" value={width} onChange={e => setWidth(e.target.value)} /></label>
        <label>Высота, px<input type="number" min="1" max="8192" value={height} onChange={e => setHeight(e.target.value)} /></label>
      </div>
      <Preview style={draft} port={port} size={validSize ? size : initialSize} onValidity={validity}
        obsTest={target ? { run: tryInObs, active: !!testUntil, disabled: sending || (!testUntil && (!validSize || validated !== draft)), target: target.name || target.path } : undefined} />
      {!validSize && <p className="co-error">Укажите целые размеры от 1 до 8192 px.</p>}
      <div className="co-bar">
        {target && <button className="primary" disabled={!validSize || (editable && !canSave)}
          onClick={() => editable ? onSave({ ...draft, name: draft.name.trim() }, size) : assign(draft, size)}>
          <Icon name="monitor" /> {editable ? "Сохранить и применить" : "Применить"} к «{target.name || target.path}»
        </button>}
        {editable ? <button className={target ? "" : "primary"} disabled={!canSave} onClick={() => onSave({ ...draft, name: draft.name.trim() })}><Icon name="save" /> Сохранить стиль</button>
          : <button onClick={() => duplicate(draft)}><Icon name="copy" /> Создать копию</button>}
        <button ref={copyButton} onClick={() => setCopyOpen(true)}><Icon name="braces" /> Скопировать весь код</button>
      </div>
      <p className="co-hint">Для доработки в ИИ-чате нажмите «Скопировать весь код» и опишите пожелания. Ответ можно вставить в редактор своего пресета.</p>
      <div className="co-bar co-tabs" role="group" aria-label="Разделы редактора">
        {editable && <button className={tab === "settings" ? "active" : ""} onClick={() => setTab("settings")}>Оформление</button>}
        {files.map(([key, , name]) => <button key={key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>{name}</button>)}
        {editable && <button className={tab === "paste" ? "active" : ""} onClick={() => setTab("paste")}>Вставить ответ ИИ</button>}
      </div>
      {tab === "settings" ? <><label>Описание стиля<input value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label><Settings style={draft} change={(key, value) => setDraft({ ...draft, settings: { ...draft.settings, [key]: value } })} /></>
        : tab === "paste" ? <><label>Ответ с четырьмя блоками кода<textarea className="co-code" spellCheck={false} value={paste} onChange={e => { setPaste(e.target.value); setProblem(""); }} /></label>
          {problem && <p className="co-error" role="alert">{problem}</p>}
          <button disabled={!paste.trim()} onClick={importCode}>Применить к черновику</button></>
        : <label>{files.find(([key]) => key === tab)?.[1]}<textarea className="co-code" spellCheck={false} readOnly={!editable} value={draft.code[tab]}
          onChange={e => setDraft({ ...draft, code: { ...draft.code, [tab]: e.target.value } })} /></label>}

    </div>
  </Modal>
    {copyOpen && <CopyCodeDialog style={draft} onClose={closeCopy} />}
  </>;
}
