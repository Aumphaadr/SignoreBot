import { useEffect, useState } from "react";
import { api, errText, type ChatStyle } from "../../api";
import { newId } from "../../api/defaults";
import { useAppState } from "../../state/AppState";
import { useNotification } from "../Notification";
import Icon from "../Icon";
import Tooltip from "../Tooltip";
import catalog from "../../../src-tauri/overlay/chat/catalog.json";
import StyleCard from "./StyleCard";
import StyleEditor from "./StyleEditor";
import { blankCode } from "./styleCode";
import type { Size } from "./layer";
import "./ChatOverlayTab.css";

function availableName(base: string, all: ChatStyle[]) {
  const names = new Set(all.map(s => s.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(base + " " + n)) n++;
  return base + " " + n;
}

type Editor = { style: ChatStyle; editable: boolean; creating: boolean };
const defaultSize = { width: 480, height: 288 };
const targetStorage = "signorebot.chatOverlay.target";

export default function ChatOverlayTab({ goTo }: { goTo: (tab: string) => void }) {
  const { config, status, updateSection } = useAppState();
  const { showConfirm } = useNotification();
  const [presets, setPresets] = useState<ChatStyle[]>([]);
  const [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  const [targetId, setTargetId] = useState(() => {
    try { return localStorage.getItem(targetStorage) || ""; } catch { return ""; }
  });
  const [editor, setEditor] = useState<Editor | null>(null);
  useEffect(() => {
    let active = true;
    api.chatOverlayCatalog().then(s => { if (active) setPresets(s); }).catch(e => { if (active) setError(errText(e)); });
    return () => { active = false; };
  }, [attempt]);
  const all = [...presets, ...config.chatOverlay.styles];
  const target = config.overlays.find(o => o.id === targetId)
    ?? config.overlays.find(o => config.chatOverlay.outputs[o.id]) ?? config.overlays[0];
  const selectedId = target?.id;
  useEffect(() => {
    if (!selectedId) return;
    setTargetId(selectedId);
    try { localStorage.setItem(targetStorage, selectedId); } catch { /* The current session keeps the selection. */ }
  }, [selectedId]);
  const output = target && config.chatOverlay.outputs[target.id];
  const assigned = all.find(s => s.id === output?.styleId);
  const port = status?.server.port || config.network.httpPort;

  const create = (source?: ChatStyle) => {
    const base = source ? structuredClone(source) : { description: "", code: { ...blankCode }, settings: { ...catalog.defaults }, controls: [] };
    const name = availableName(source ? source.name + " — копия" : "Мой стиль", all);
    setEditor({ style: { ...base, id: newId("user"), name }, editable: true, creating: true });
  };
  const save = (next: ChatStyle, apply?: Size) => {
    updateSection("chatOverlay", prev => ({
      styles: prev.styles.some(s => s.id === next.id) ? prev.styles.map(s => s.id === next.id ? next : s) : [...prev.styles, next],
      outputs: apply && target ? { ...prev.outputs, [target.id]: { styleId: next.id, ...apply } } : prev.outputs,
    }));
    setEditor(null);
  };
  const assign = (style: ChatStyle, size: Size) => {
    if (!target) return;
    if (output?.styleId !== style.id || output.width !== size.width || output.height !== size.height) {
      updateSection("chatOverlay", prev => ({ ...prev, outputs: { ...prev.outputs,
        [target.id]: { styleId: style.id, width: size.width, height: size.height } } }));
    }
    setEditor(null);
  };
  const disable = () => {
    if (!target) return;
    updateSection("chatOverlay", prev => {
      const outputs = { ...prev.outputs }; delete outputs[target.id];
      return { ...prev, outputs };
    });
  };
  const remove = (style: ChatStyle) => {
    const count = Object.values(config.chatOverlay.outputs).filter(o => o?.styleId === style.id).length;
    showConfirm("Удалить пресет «" + style.name + "»?" + (count ? " Чат будет выключен на назначенных оверлеях (" + count + ")." : ""), () => {
      updateSection("chatOverlay", prev => ({ styles: prev.styles.filter(s => s.id !== style.id),
        outputs: Object.fromEntries(Object.entries(prev.outputs).filter(([, o]) => o?.styleId !== style.id)) }));
    });
  };
  const card = (style: ChatStyle, builtin: boolean) => <StyleCard key={style.id} style={style} builtin={builtin}
    active={style.id === output?.styleId} port={port} select={target ? () => assign(style, output || defaultSize) : undefined}
    open={() => setEditor({ style, editable: false, creating: false })} duplicate={() => create(style)}
    edit={() => setEditor({ style, editable: true, creating: false })} remove={() => remove(style)} />;
  return <section className="co-tab">
    <h2><Icon name="palette" /> Оверлей чата</h2>
    <div className="co-card co-target">
      <div><div className="co-label-line"><label htmlFor="co-target">На какой оверлей выводить чат?</label>
        <Tooltip text="Выберите источник, который уже добавлен в разделе «Оверлеи». Для каждого оверлея можно назначить свой пресет и размер чата." /></div>
        {target ? <select id="co-target" value={target.id} onChange={e => setTargetId(e.target.value)}>
          {config.overlays.map(o => <option key={o.id} value={o.id}>{o.name || o.path}</option>)}</select>
          : <button onClick={() => goTo("overlays")}><Icon name="plus" /> Создать оверлей</button>}
      </div>
      {target && <div className="co-bar">
        {assigned && output ? <><span>{assigned.name} · {output.width} × {output.height} px</span><button onClick={disable}>Выключить чат</button></>
          : <span className="co-hint">Чат выключен</span>}
      </div>}
    </div>
    <section className="co-gallery" aria-labelledby="co-builtins">
      <div className="co-label-line"><h3 id="co-builtins">Предустановленные (неизменяемые)</h3>
        <Tooltip text="Клик по карточке сразу применяет стиль. Глаз открывает предпросмотр, а кнопка копирования создаёт пользовательский пресет для редактирования." /></div>
      {presets.length ? <div className="co-grid">{presets.map(style => card(style, true))}</div>
        : error ? <div role="alert">{error} <button onClick={() => { setError(""); setAttempt(n => n + 1); }}>Повторить</button></div> : <p>Загружаем пресеты…</p>}
    </section>
    <section className="co-gallery" aria-labelledby="co-custom">
      <h3 id="co-custom">Пользовательские</h3>
      <div className="co-grid">
        {config.chatOverlay.styles.map(style => card(style, false))}
        <button className="co-new" onClick={() => create()}><Icon name="plus" size={40} />Создать с нуля</button>
      </div>
    </section>
    {editor && <StyleEditor key={editor.style.id} initial={editor.style} editable={editor.editable} creating={editor.creating}
      initialSize={output || defaultSize} target={target} port={port} onClose={() => setEditor(null)} onSave={save} assign={assign} duplicate={create} />}
  </section>;
}
