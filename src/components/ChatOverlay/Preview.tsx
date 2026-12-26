import { useEffect, useRef, useState } from "react";
import type { ChatStyle } from "../../api";
import Icon from "../Icon";
import Tooltip from "../Tooltip";
import { demoAssets, demoRows, extraRow, filterDemo, scenarios, type DemoRow, type Scenario } from "./examples";
import { chatFrameUrl, type FrameReport, type Layer, type Size, type Snapshot } from "./layer";

function snapshot(rows: DemoRow[], style: ChatStyle): Snapshot {
  // The initial conversation has already passed the broadcast delay. New replies run on the live clock.
  const delay = Math.max(0, Number(style.settings.delay) || 0) * 1000;
  const history = rows.map(r => delay && !r.id.startsWith("extra-") ? { ...r, timestamp: r.timestamp - delay } : r);
  return { rows: filterDemo(history, style.settings), now: Date.now(), generation: 1, moderation: 0 };
}

export default function Preview({ style, size, port, onValidity, obsTest }: {
  obsTest?: { run: (scenario: Scenario) => void; active: boolean; disabled: boolean; target: string };
  style: ChatStyle; size: Size; port: number; onValidity?: (style: ChatStyle, valid: boolean) => void;
}) {
  const [scenario, setScenario] = useState<Scenario>("conversation");
  const [rows, setRows] = useState(() => demoRows(scenario, Date.now()));
  const [error, setError] = useState("");
  const [failedFonts, setFailedFonts] = useState<string[]>([]);
  const [clipped, setClipped] = useState(false);
  const [scale, setScale] = useState(1);
  const viewport = useRef<HTMLDivElement>(null), canvas = useRef<HTMLDivElement>(null);
  const current = useRef<Layer | null>(null), latestRows = useRef(rows), serial = useRef(0);
  const receive = useRef<(data: FrameReport) => void>(() => {});
  latestRows.current = rows;

  useEffect(() => {
    const area = viewport.current!;
    const resize = () => setScale(Math.min(area.clientWidth / size.width, area.clientHeight / size.height, 1));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(area);
    return () => observer.disconnect();
  }, [size.width, size.height]);

  useEffect(() => {
    const layer = new window.SignoreChatLayer(canvas.current!, chatFrameUrl(port), data => receive.current(data), demoAssets);
    current.current = layer;
    return () => { layer.destroy(); current.current = null; };
  }, [port]);

  useEffect(() => {
    let bad = false;
    let timeout: ReturnType<typeof setTimeout>;
    setError(""); setClipped(false); setFailedFonts([]);
    const start = setTimeout(() => {
      timeout = setTimeout(() => {
        setError("Превью недоступно. Проверьте состояние локального сервера в разделе «Оверлеи».");
        onValidity?.(style, false);
      }, 7000);
      receive.current = report => {
        if (report.type === "error") {
          clearTimeout(timeout); bad = true; setError(report.text || "Ошибка в коде стиля."); onValidity?.(style, false);
        } else if (report.type === "applied") {
          clearTimeout(timeout);
          setFailedFonts(report.failedFonts ?? []);
          if (!bad) { setError(""); onValidity?.(style, true); }
        } else if (report.type === "fit") setClipped(Boolean(report.clipped));
      };
      current.current?.configure({ style }, snapshot(latestRows.current, style));
    }, 200);
    return () => { clearTimeout(start); clearTimeout(timeout); receive.current = () => {}; };
  }, [style, port, onValidity]);

  useEffect(() => { current.current?.update(snapshot(rows, style)); }, [rows, style]);
  const replay = (next: Scenario) => { setScenario(next); setRows(demoRows(next, Date.now())); };
  return <div className="co-preview">
    <div className="co-bar co-preview-controls">
      <label className="co-scenario">Пример <select aria-label="Пример" value={scenario} onChange={e => replay(e.target.value as Scenario)}>
        {Object.entries(scenarios).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <button type="button" className="co-replay" onClick={() => replay(scenario)} title="Начать пример заново" aria-label="Начать пример заново"><Icon name="rotate-ccw" /></button>
      <button type="button" onClick={() => { const next = extraRow(serial.current++); setRows(r => [...r.slice(-99), next]); }}><Icon name="plus" /> Реплика</button>
    </div>
    {obsTest && <div className="co-test"><button type="button" disabled={obsTest.disabled} onClick={() => obsTest.run(scenario)}>
      <Icon name={obsTest.active ? "stop" : "play"} /> {obsTest.active ? "Остановить тест" : "Тест в OBS"}</button>
      <span className="co-hint">Оверлей «{obsTest.target}» <Tooltip text="Выбранный пример появится на сцене OBS на 12 секунд. Затем вернётся живой чат. Так можно проверить и несохранённые изменения." /></span></div>}
    <div className="co-stage" ref={viewport}>
      <div style={{ width: size.width * scale, height: size.height * scale }}><div className="co-canvas" ref={canvas}
        style={{ width: size.width, height: size.height, transform: "scale(" + scale + ")" }} /></div>
    </div>
    {error && <p className="co-error" role="alert">{error}</p>}
    {failedFonts.length > 0 && !error && <p className="co-hint" role="status">
      Не удалось загрузить некоторые начертания шрифтов ({failedFonts.join(", ")}). Проверьте текст в OBS или выберите другой шрифт.
    </p>}
    {clipped && !error && <p className="co-hint">Реплика обрезается по высоте. Увеличьте высоту оверлея или уменьшите шрифт в редакторе стиля.</p>}
  </div>;
}
