import Icon from "../Icon";
import { useCallback, useEffect, useState } from "react";
import { api, errText, type RaidShoutoutMode, type ShoutoutStatus } from "../../api";
import { useAppState } from "../../state/AppState";
import { useNotification, NOTIFICATION_TYPES } from "../Notification";
import Tooltip from "../Tooltip";
import { Em, Hint } from "../Common/hints";
import "./ShoutoutsTab.css";

const RAID_MODES: { value: RaidShoutoutMode; label: string; description: string }[] = [
  { value: "none", label: "Ни за какие рейды", description: "За рейды бот шатаут не делает." },
  { value: "listed", label: "Только если стример есть в списке", description: "Шатаут получит стример, который привёл рейд, — если его логин есть в списке ниже." },
  { value: "unlisted", label: "Только если стримера нет в списке", description: "Шатаут получит стример, который привёл рейд, — если его логина нет в списке ниже." },
  { value: "all", label: "За любой рейд", description: "Шатаут получит любой стример, который привёл рейд." },
];
const SOURCE: Record<string, string> = { message: "сообщение", activity: "действие", raid: "рейд", manual: "ручной" };

export default function ShoutoutsTab() {
  const { config, setSection, onChanged } = useAppState();
  const { showNotification, showConfirm } = useNotification();
  const so = config.shoutout;
  const [name, setName] = useState("");
  const [st, setSt] = useState<ShoutoutStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.shoutoutStatus().then(setSt).catch(() => {}), []);
  useEffect(() => { void load(); const i = setInterval(() => void load(), 5000); return () => clearInterval(i); }, [load]);
  useEffect(() => onChanged("shoutout", () => void load()), [onChanged, load]);

  const add = () => {
    const n = name.trim().toLowerCase().replace(/^@/, "");
    if (!n) return void showNotification("Введите имя пользователя", NOTIFICATION_TYPES.WARNING, 2000);
    if (so.autoList.includes(n)) return void showNotification("Пользователь уже в списке", NOTIFICATION_TYPES.WARNING, 2000);
    setSection("shoutout", { ...so, autoList: [...so.autoList, n] });
    setName("");
    showNotification(`${n} добавлен в авто-шатаут`, NOTIFICATION_TYPES.SUCCESS, 2000);
  };
  const trigger = async (u: string) => {
    setBusy(true);
    try { await api.shoutoutTrigger(u); showNotification(`Шатаут для ${u} добавлен в очередь`, NOTIFICATION_TYPES.SUCCESS, 2000); void load(); }
    catch (e) { showNotification(`${errText(e)}`, NOTIFICATION_TYPES.ERROR, 3000); }
    finally { setBusy(false); }
  };
  const cooldown = (ms: number) => {
    if (ms <= 0) return "Готов";
    const s = Math.ceil(ms / 1000), m = Math.floor(s / 60);
    return m > 0 ? `${m} мин ${s % 60} сек` : `${s} сек`;
  };
  const inQueue = (u: string) => st?.queue.some((q) => q.username.toLowerCase() === u) ?? false;
  const isDone = (u: string) => st?.done.some((d) => d.username === u) ?? false;
  const mode = RAID_MODES.find((m) => m.value === so.raidMode) ?? RAID_MODES[0];

  return (
    <div className="shoutouts-tab">
      <div className="shoutouts-header">
        <h2><Icon name="megaphone" /> Автоматический шатаут</h2>
        <p className="shoutouts-description">Бот делает шатаут пользователям из списка при первом действии за сессию: сообщении, фоллове, подписке, подарке, награде, Bits или серии просмотров. Текст не обязателен. Кулдаун между шатаутами — <span className="shoutout-duration">{Math.round(so.cooldownSec / 60)} мин. <Tooltip text="Шатаут выполняется от имени стримера (нужны права moderator:manage:shoutouts). Twitch не даёт делать шатаут, когда стрим офлайн." /></span></p>
      </div>
      <div className="shoutouts-content">
        <div className="shoutout-list-section">
          <h3><Icon name="users" /> Шатаут для рейдов</h3>
          <div className="raid-mode-control">
            <label htmlFor="raid-shoutout-mode">За какие рейды делать шатаут? <Tooltip text="Рейд приводит другой стример: он отправляет к вам своих зрителей. Шатаут за рейд получает этот стример, один на весь рейд — пришедшие зрители в очередь не попадают, сколько бы их ни было." /></label>
            <select id="raid-shoutout-mode" value={so.raidMode} onChange={(e) => { setSection("shoutout", { ...so, raidMode: e.target.value as RaidShoutoutMode }); showNotification(`Режим шатаута за рейд: ${RAID_MODES.find((m) => m.value === e.target.value)?.label}`, NOTIFICATION_TYPES.SUCCESS, 2000); }} className="raid-mode-select">
              {RAID_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </div>
          <p className="raid-mode-description">{mode.description}</p>
        </div>

        <div className="shoutout-list-section">
          <h3><Icon name="user-plus" /> Список для авто-шатаута</h3>
          <div className="shoutout-users-list">
            {so.autoList.length === 0 ? (
              <div className="empty-shoutout-list"><p><Icon name="inbox" /> Список пуст</p><p className="hint">Добавьте пользователей для автоматического шатаута</p></div>
            ) : so.autoList.map((u) => (
              <div key={u} className="shoutout-user-card">
                <div className="shoutout-user-info">
                  <span className="shoutout-username">{u}</span>
                  {isDone(u) && <Hint text={<>автоматический шатаут для <Em>{u}</Em> уже выполнен в этой сессии; список выполненных можно сбросить ниже</>}><span className="shoutout-done-badge"><Icon name="circle-check" /> Выполнено</span></Hint>}
                  {inQueue(u) && <Hint text={<>шатаут для <Em>{u}</Em> находится в очереди; бот отправляет шатауты с учётом кулдауна Twitch</>}><span className="shoutout-queue-badge"><Icon name="hourglass" /> В очереди</span></Hint>}
                </div>
                <div className="shoutout-user-actions">
                  <button className="shoutout-trigger-btn" onClick={() => void trigger(u)} disabled={busy} title="Шатаут вручную"><Icon name="megaphone"  /> Шатаутнуть</button>
                  <button className="shoutout-remove-btn" onClick={() => showConfirm(`Удалить ${u} из списка авто-шатаутов?`, () => { setSection("shoutout", { ...so, autoList: so.autoList.filter((x) => x !== u) }); showNotification(`${u} удалён из авто-шатаута`, NOTIFICATION_TYPES.WARNING, 2000); })}><Icon name="trash"  /></button>
                </div>
              </div>
            ))}
          </div>
          <div className="add-shoutout-form">
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Логин пользователя (например: twitchuser)" className="shoutout-input" />
            <button onClick={add} className="add-shoutout-btn"><Icon name="plus"  /> Добавить</button>
          </div>
          <div className="add-shoutout-form" style={{ marginTop: 12 }}>
            <input type="text" placeholder="Шатаутнуть любого (логин)" className="shoutout-input" onKeyDown={(e) => { if (e.key === "Enter") { const v = (e.target as HTMLInputElement).value.trim(); if (v) { void trigger(v); (e.target as HTMLInputElement).value = ""; } } }} />
            <span className="form-hint" style={{ margin: 0, alignSelf: "center" }}>Enter — добавить в очередь без включения в список</span>
          </div>
        </div>

        {st && (
          <div className="shoutout-status-section">
            <div className="shoutout-status-header">
              <h3><Icon name="chart-bar" /> Статус шатаутов</h3>
              <button onClick={() => { void api.shoutoutReset().then(load); showNotification("Список выполненных шатаутов сброшен", NOTIFICATION_TYPES.SUCCESS, 2000); }} className="reset-shoutout-btn"><Icon name="rotate-ccw"  /> Сбросить выполненные</button>
            </div>
            <div className="shoutout-status-grid">
              <div className="status-card"><div className="status-icon"><Icon name="circle-check" /> </div><div className="status-info"><div className="status-label">Выполнено</div><div className="status-value">{st.done.length}</div></div></div>
              <div className="status-card"><div className="status-icon"><Icon name="hourglass" /> </div><div className="status-info"><div className="status-label">В очереди</div><div className="status-value">{st.queue.length}</div></div></div>
              <div className="status-card"><div className="status-icon"><Icon name="stopwatch" /> </div><div className="status-info"><div className="status-label">Кулдаун</div><div className="status-value">{cooldown(st.cooldownRemainingMs)}</div></div></div>
            </div>
            {st.queue.length > 0 && (
              <div className="queue-list"><strong>Очередь:</strong>
                <div className="queue-items">
                  {st.queue.map((q) => (
                    <span key={q.id} className="queue-item">
                      <span className="queue-item-text">{q.username}<span className="shoutout-source"> {SOURCE[q.source]}{st.currentId === q.id ? " · отправляется" : ""}</span></span>
                      <button type="button" className="queue-remove-btn" title="Удалить из очереди" disabled={st.currentId === q.id} onClick={() => api.shoutoutRemove(q.id).then(load).catch((e) => showNotification(`${errText(e)}`, NOTIFICATION_TYPES.ERROR, 3000))}><Icon name="x"  /></button>
                    </span>
                  ))}
                </div>
              </div>
            )}
            {st.done.length > 0 && (
              <div className="done-list"><strong>Авто-шатаут за сессию:</strong>
                <div className="done-items">{st.done.map((d) => <span key={d.username} className="done-item">{d.username}<span className="shoutout-source"> {d.sources.map((s) => SOURCE[s]).join(", ")}</span></span>)}</div>
              </div>
            )}
          </div>
        )}

        <div className="shoutout-info">
          <h4><Icon name="book-open" /> Как это работает</h4>
          <ul>
            <li>Первое сообщение, фоллов, подписка, дарение или получение подарочной подписки, награда за баллы, Bits или серия просмотров пользователя из списка ставят его в очередь — даже без текста</li>
            <li>За рейд шатаут получает стример, который его привёл, — один на рейд, по режиму выше</li>
            <li>Авто-шатаут за действие не мешает более позднему шатауту за рейд, но рейд блокирует последующий авто-шатаут за действие</li>
            <li>Кулдаун между шатаутами — 2 минуты (ограничение Twitch)</li>
            <li>Если стример или модератор сделал шатаут на Twitch, бот снимет этого гостя с любой позиции в очереди. Остальные получат шатауты по порядку после общей паузы. Повторный шатаут тому же гостю доступен через час.</li>
            <li>Список выполненных сбрасывается при перезапуске или кнопкой «Сбросить»</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
