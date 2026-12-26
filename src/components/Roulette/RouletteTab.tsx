import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText, type Roulette, type RouletteStatus, type Spin } from "../../api";
import { newId } from "../../api/defaults";
import { useAppState } from "../../state/AppState";
import Modal from "../Common/Modal";
import Icon, { type IconName } from "../Icon";
import { NOTIFICATION_TYPES, useNotification } from "../Notification";
import Tooltip from "../Tooltip";
import { Cells, PictureEditor, type Edit } from "./Cells";
import { Picture, Preview, Swatch, Tool } from "./Controls";
import { copyRoulette, create, issue, kit, packs, probe, type Url } from "./model";
import { Design, SoundPanel } from "./Settings";
import { RewardPanel } from "./Rewards";
import "./Roulette.css";

type Action = "create" | "rename" | "copy";
const key = "signorebot.roulette";
const tabs: Record<string, [IconName, string]> = {
  cells: ["layers", "Ячейки"],
  design: ["palette", "Оформление"],
  sound: ["volume", "Звук"],
  rewards: ["channel-points", "Баллы канала"],
};
const labels: Record<string, string> = { manual: "Вручную", test: "Тест в OBS", probe: "Проба", replay: "Повтор" };
const source = (x: Spin) => x.viewer || labels[x.source];
const result = (x: Spin) => x.roulette.cells.find((c) => c.id === x.winner);
const cellCount = (r: Roulette) => {
  const n = r.cells.filter((c) => c.enabled).length;
  return (
    n +
    " " +
    (n % 100 >= 11 && n % 100 <= 14 ? "ячеек" : n % 10 === 1 ? "ячейка" : [2, 3, 4].includes(n % 10) ? "ячейки" : "ячеек")
  );
};
const nextName = (base: string, all: Roulette[]) => {
  let value = base;
  for (let n = 2; all.some((x) => x.name === value); ++n) value = base + " " + n;
  return value;
};

function NameEditor({
  list,
  current,
  action,
  url,
  close,
  save,
}: {
  list: Roulette[];
  current?: Roulette;
  action: Action;
  url: Url;
  close: () => void;
  save: (r: Roulette) => void;
}) {
  const { config } = useAppState();
  const [pack, setPack] = useState("bloom");
  const [name, setName] = useState(() =>
    action === "rename" ? current!.name : nextName(action === "copy" ? current!.name + " — копия" : packs.bloom[0], list),
  );
  const [edited, setEdited] = useState(false);
  const title = { create: "Новая рулетка", rename: "Переименовать рулетку", copy: "Создать копию" }[action];
  const taken = list.some(
    (x) => (action !== "rename" || x.id !== current?.id) && x.name.toLowerCase() === name.trim().toLowerCase(),
  );
  return (
    <Modal isOpen title={title} onClose={close}>
      <form
        className="rt-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (taken || !name.trim()) return;
          const n = name.trim();
          save(
            action === "rename"
              ? { ...current!, name: n }
              : action === "copy"
                ? copyRoulette(current!, n)
                : create(pack, n, current?.overlayId || (config.overlays.length === 1 ? config.overlays[0].id : "")),
          );
          close();
        }}
      >
        <label className="rt-field">
          Название
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setEdited(!!e.target.value.trim());
            }}
            maxLength={70}
            autoFocus
            onFocus={(e) => e.target.select()}
          />
        </label>
        {taken && <p className="rt-issue">Это название уже занято</p>}
        {action === "create" && (
          <div className="rt-packs">
            {Object.entries(packs).map(([id, [label, subtitle]]) => (
              <button
                type="button"
                key={id}
                aria-pressed={id === pack}
                onClick={() => {
                  setPack(id);
                  if (!edited) setName(nextName(label, list));
                }}
              >
                {id === "blank" ? (
                  <span className="rt-swatch">
                    <Icon name="plus" size={26} />
                  </span>
                ) : (
                  <Swatch skin={id} url={url} />
                )}
                <span>
                  {label}
                  <small>{subtitle}</small>
                </span>
              </button>
            ))}
          </div>
        )}
        {action === "copy" && <p>Оформление, звук и ячейки сохранятся. Привязанная награда останется у оригинала.</p>}
        <div className="rt-line rt-end">
          <button type="button" onClick={close}>
            Отмена
          </button>
          <button className="primary" type="submit" disabled={taken || !name.trim()}>
            {action === "rename" ? "Сохранить" : "Создать"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RunList({ items, history, close }: { items: Spin[]; history: boolean; close: () => void }) {
  const { showNotification } = useNotification();
  const { config } = useAppState();
  const run = async (x: Spin) => {
    try {
      if (history) {
        await api.rouletteReplay(x.id);
        close();
      } else await api.rouletteCancel(x.id);
    } catch (e) {
      showNotification(errText(e), NOTIFICATION_TYPES.ERROR);
    }
  };
  return (
    <Modal isOpen title={history ? "История запусков" : "Очередь рулеток"} onClose={close}>
      <div className="rt-dialog">
        {items.length === 0 && (
          <p>{history ? "Здесь будут последние 20 запусков. Пробы и тесты не сохраняются." : "В очереди пока никого нет."}</p>
        )}
        {items.map((x) => {
          const cell = result(x);
          const overlay = config.overlays.find((o) => o.id === x.roulette.overlayId)?.name;
          return (
            <div key={x.id} className="rt-line rt-log">
              <small>{history ? new Date(x.at).toLocaleString("ru-RU") : x.phase === "waiting" ? "Ожидает" : "Сейчас"}</small>
              <div>
                <strong>{history ? cell?.text : x.roulette.name}</strong>
                <small>
                  {history ? x.roulette.name : overlay} · {source(x)}{" "}
                  {history && cell && " · " + kit.percentage(kit.chance(x.roulette, cell))}
                </small>
                {history && x.phase === "uncertain" && <small className="rt-issue">Показ не подтверждён</small>}
              </div>
              <Tool
                icon={history ? "repeat" : x.phase === "waiting" ? "x" : "stop"}
                label={history ? "Показать тот же результат" : x.phase === "waiting" ? "Снять с очереди" : "Остановить показ"}
                click={() => void run(x)}
              />
            </div>
          );
        })}
        {history && items.length > 0 && <p>Повтор покажет тот же результат без нового выбора и действий в Twitch.</p>}
      </div>
    </Modal>
  );
}

const templates = Object.keys(packs)
  .filter((k) => k !== "blank")
  .map((k) => create(k, packs[k][0], ""));

export default function RouletteTab({ goTo }: { goTo: (id: string) => void }) {
  const { config, updateSection, status, onChanged } = useAppState();
  const { showNotification, showConfirm } = useNotification();
  const list = config.roulettes;
  const [selected, setSelected] = useState(() => localStorage.getItem(key));
  const r = list.find((x) => x.id === selected) ?? list[0];
  const [tab, setTab] = useState("cells");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [dialog, setDialog] = useState<"history" | "queue" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [runs, setRuns] = useState<RouletteStatus>({ queue: [], history: [], issue: "" });
  const [local, setLocal] = useState<Spin>();
  const [playing, setPlaying] = useState(false);
  const [sending, setSending] = useState(false);
  const lastClick = useRef(-Infinity);
  const choices = useRef<HTMLDivElement>(null);
  const port = status?.server.port || config.network.httpPort;
  const overlayKey = status?.server.overlayKey || config.network.overlayKey;
  const url = useCallback(
    (name: string) => `http://127.0.0.1:${port}/media/${encodeURIComponent(name)}?key=${encodeURIComponent(overlayKey)}`,
    [port, overlayKey],
  );
  useEffect(() => {
    let live = true,
      rev = 0;
    let previous: string | undefined;
    const load = async () => {
      const current = ++rev;
      try {
        const data = await api.rouletteStatus();
        if (live && current === rev) {
          if (previous !== undefined && data.issue && data.issue !== previous)
            showNotification(data.issue, NOTIFICATION_TYPES.WARNING, 6000);
          previous = data.issue;
          setRuns(data);
        }
      } catch (e) {
        if (live) showNotification(errText(e), NOTIFICATION_TYPES.ERROR);
      }
    };
    void load();
    const off = onChanged("roulette", () => void load());
    return () => {
      live = false;
      off();
    };
  }, [onChanged, showNotification]);
  useEffect(() => {
    const rail = choices.current;
    const active = rail?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (rail && active) {
      const offset = active.getBoundingClientRect().left - rail.getBoundingClientRect().left;
      if (offset < 0 || offset + active.offsetWidth > rail.clientWidth) rail.scrollLeft += offset - 2;
    }
  }, [r?.id]);
  useEffect(() => {
    if (!expanded) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [expanded]);
  const sync = (next: Roulette) =>
    updateSection("roulettes", (all) =>
      all.some((x) => x.id === next.id) ? all.map((x) => (x.id === next.id ? next : x)) : [...all, next],
    );
  const reset = () => {
    setLocal(undefined);
    setPlaying(false);
  };
  const choose = (id: string) => {
    reset();
    setSelected(id);
    localStorage.setItem(key, id);
  };
  const patch = (p: Partial<Roulette>) => {
    reset();
    updateSection("roulettes", (all) => all.map((x) => (x.id === r.id ? { ...x, ...p } : x)));
  };
  const remove = () => {
    const linked = config.rewards.find((x) => x.rouletteId === r.id);
    showConfirm(
      `Удалить «${r.name}»?${linked ? ` Связь с «${linked.rewardTitle}» будет снята. Сама награда останется на Twitch.` : ""} Принятые запуски сохранят свои настройки.`,
      () => {
        updateSection("roulettes", (all) => all.filter((x) => x.id !== r.id));
        reset();
      },
    );
  };
  const jobs = r?.overlayId ? runs.queue.filter((j) => j.roulette.overlayId === r.overlayId) : [];
  const active = jobs[0];
  useEffect(() => {
    if (active) {
      setLocal(undefined);
      setPlaying(false);
    }
  }, [active?.id]);
  const spin = active ?? local;
  const linked = status?.overlays.find((o) => o.id === r?.overlayId)?.connected;
  const problem = r ? issue(r) : "";
  const unavailable = !!problem || !linked || sending || jobs.length >= 6;
  const start = async (test: boolean) => {
    if (performance.now() - lastClick.current < 600 || sending) return;
    lastClick.current = performance.now();
    reset();
    setSending(true);
    try {
      await api.rouletteLaunch(r, test);
      if (active) showNotification(`«${r.name}» добавлена в очередь`, NOTIFICATION_TYPES.SUCCESS, 2500);
    } catch (e) {
      showNotification(errText(e), NOTIFICATION_TYPES.ERROR, 5000);
    } finally {
      setSending(false);
    }
  };
  const tryLocal = () => {
    setLocal({
      roulette: r,
      id: newId("probe"),
      winner: probe(r).id,
      source: "probe",
      phase: "playing",
      at: Date.now(),
      elapsedMs: 0,
      viewer: "",
    });
    setPlaying(true);
  };
  const stage =
    spin && (spin.phase === "shown" || (!active && !playing))
      ? result(spin)?.text
      : spin?.phase === "playing"
        ? "Вращение"
        : "Подготовка";
  const showTitle = spin
    ? `${spin.roulette.name} · ${source(spin)} · ${stage}`
    : problem ||
      (!r?.overlayId ? "Выберите оверлей для запуска" : !linked ? "Источник отключён. Доступна проба." : "Готово к запуску");
  return (
    <div className="rt">
      <div className="rt-line rt-between">
        <h2>
          <Icon name="dice" size={25} /> Рулетки
        </h2>
        <div className="rt-line">
          <button onClick={() => setDialog("history")}>
            <Icon name="clock" />
            История
          </button>
          <button className={!r ? "primary" : ""} onClick={() => setAction("create")}>
            <Icon name="plus" />
            Создать рулетку
          </button>
        </div>
      </div>
      {!r ? (
        <section className="rt-starters">
          <p>Выберите готовую рулетку или создайте свою. В каждом шаблоне можно менять задания, оформление, шансы и звук.</p>
          <div>
            {templates.map((t) => (
              <button
                key={t.skin}
                onClick={() => {
                  const next = create(t.skin, t.name, config.overlays.length === 1 ? config.overlays[0].id : "");
                  sync(next);
                  choose(next.id);
                  setTab("cells");
                }}
              >
                <Preview r={t} url={url} />
                <span>
                  <strong>{t.name}</strong>
                  <small>{packs[t.skin][1]}</small>
                </span>
                <Icon name="plus" />
              </button>
            ))}
          </div>
          <button
            onClick={() => {
              const next = create("blank", "Моя рулетка", config.overlays.length === 1 ? config.overlays[0].id : "");
              sync(next);
              choose(next.id);
              setTab("cells");
            }}
          >
            <Icon name="plus" />
            Создать с нуля
          </button>
        </section>
      ) : (
        <>
          <div className="rt-choices" ref={choices}>
            {list.map((item) => {
              const reward = config.rewards.find((x) => x.rouletteId === item.id);
              const skin = kit.skins[item.skin];
              return (
                <button
                  key={item.id}
                  aria-pressed={r.id === item.id}
                  onClick={() => {
                    if (r.id !== item.id) choose(item.id);
                  }}
                >
                  <span className="rt-avatar" style={{ backgroundColor: skin.hue + "18" }}>
                    <Picture id={skin.card} url={url} />
                  </span>
                  <span className="rt-cut">
                    <strong>{item.name}</strong>
                    <small>
                      {cellCount(item)} · {reward ? (reward.enabled ? "За баллы" : "Выключено") : "Вручную"}
                    </small>
                  </span>
                  {r.id === item.id && <Icon name="circle-check" size={19} />}
                </button>
              );
            })}
          </div>
          <section className="rt-view">
            <div className="rt-line rt-between rt-commands">
              <div className="rt-tools">
                <h3>{r.name}</h3>
                <Tool icon="pencil" label="Переименовать" click={() => setAction("rename")} />
                <Tool icon="copy" label="Создать копию" click={() => setAction("copy")} />
                <Tool icon="trash" label="Удалить рулетку" click={remove} danger />
              </div>
              <div className="rt-line">
                {config.overlays.length ? (
                  <label className="rt-route">
                    <i className={linked ? "online" : ""} />
                    <select aria-label="Оверлей" value={r.overlayId} onChange={(e) => patch({ overlayId: e.target.value })}>
                      <option value="">Без оверлея</option>
                      {config.overlays.map((o) => (
                        <option key={o.id} value={o.id}>
                          Оверлей «{o.name}»
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <button onClick={() => goTo("overlays")}>
                    <Icon name="plus" />
                    Создать оверлей
                  </button>
                )}
                <Tooltip inline text="Прокрутить только в редакторе">
                  <button disabled={!!problem || !!active || playing} onClick={tryLocal}>
                    <Icon name="eye" />
                    Проба
                  </button>
                </Tooltip>
                <Tool
                  icon="flask-conical"
                  label="Тест в OBS с меткой «ТЕСТ» без записи в историю"
                  disabled={unavailable}
                  click={() => void start(true)}
                />
                <button className="primary rt-play" disabled={unavailable} onClick={() => void start(false)}>
                  <Icon name={active ? "plus" : "play"} />
                  {active ? "В очередь" : "Запустить"}
                </button>
              </div>
            </div>
            <div className={`rt-screen${expanded ? " expanded" : ""}`}>
              <Preview
                r={spin?.roulette ?? r}
                url={url}
                spin={spin}
                onFinish={() => setPlaying(false)}
                showLabel={tab === "design" && !spin}
              />
              <Tool
                icon={expanded ? "x" : "zoom-in"}
                label={expanded ? "Свернуть" : "Развернуть ленту"}
                click={() => setExpanded(!expanded)}
              />
            </div>
            <div className="rt-line rt-between rt-bar">
              <div className="rt-line">
                <Tool
                  icon={r.muted || !r.volume ? "volume-x" : "volume"}
                  label={(r.muted || !r.volume ? "Включить звук" : "Выключить звук") + (active ? " для следующих запусков" : "")}
                  click={() => patch({ muted: !r.muted && !!r.volume, volume: r.volume || 40 })}
                />
                <input
                  aria-label="Общая громкость"
                  type="range"
                  min={0}
                  max={100}
                  value={r.volume}
                  onChange={(e) => patch({ volume: Number(e.target.value), muted: false })}
                />
                <output>{r.volume} %</output>
              </div>
              <span role="status">{showTitle}</span>
              {active && <Tool icon="stop" label="Остановить показ" click={() => void api.rouletteCancel(active.id)} />}
              {playing && !active && <Tool icon="stop" label="Остановить пробу" click={reset} />}
              <button className="small" onClick={() => setDialog("queue")}>
                <Icon name="list-ordered" />
                {jobs.length >= 6 ? "Очередь заполнена" : `Очередь · ${runs.queue.filter((x) => x.phase === "waiting").length}`}
              </button>
            </div>
          </section>
          <div className="rt-line rt-tabs">
            {Object.entries(tabs).map(([id, [icon, label]]) => (
              <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
                <Icon name={icon} />
                {label}
              </button>
            ))}
          </div>
          {tab === "cells" && <Cells r={r} url={url} patch={patch} edit={setEdit} />}
          {tab === "design" && <Design r={r} url={url} patch={patch} edit={setEdit} />}
          {tab === "sound" && <SoundPanel r={r} url={url} patch={patch} busy={!!active || playing} />}
          {tab === "rewards" && <RewardPanel r={r} goTo={goTo} />}
          {edit && <PictureEditor r={r} edit={edit} patch={patch} url={url} close={() => setEdit(null)} />}
        </>
      )}
      {action && (
        <NameEditor
          list={list}
          current={r}
          action={action}
          url={url}
          close={() => setAction(null)}
          save={(next) => {
            sync(next);
            choose(next.id);
            if (action !== "rename") setTab("cells");
          }}
        />
      )}
      {dialog && <RunList history={dialog === "history"} items={runs[dialog]} close={() => setDialog(null)} />}
    </div>
  );
}
