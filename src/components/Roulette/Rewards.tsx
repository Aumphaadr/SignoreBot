import { useEffect, useState } from "react";
import { api, errText, type ChannelReward, type Reward, type Roulette } from "../../api";
import { defaultReward } from "../../api/defaults";
import { useAppState } from "../../state/AppState";
import Icon from "../Icon";
import Tooltip from "../Tooltip";
import { Toggle, Tool } from "./Controls";

export function withLink(r: Reward, id: string): Reward {
  const empty = !r.response.chat.enabled && !r.response.media.enabled;
  return {
    ...r,
    rouletteId: id,
    rouletteConfirm: false,
    enabled: !id && empty ? false : r.enabled,
    refundIfUnavailable: !id && !r.response.media.enabled ? false : r.refundIfUnavailable,
  };
}

function Confirmation({ reaction, info, change }: { reaction: Reward; info?: ChannelReward; change: (r: Reward) => void }) {
  const { status } = useAppState();
  const canManage = !!info?.isManaged && !info.skipQueue && status?.broadcaster.scopes.includes("channel:manage:redemptions");
  return (
    <div className="rt-fields">
      <div className="rt-line">
        <Toggle
          value={reaction.rouletteConfirm}
          disabled={!canManage && !reaction.rouletteConfirm}
          set={(rouletteConfirm) => change({ ...reaction, rouletteConfirm })}
        >
          Подтверждать награду после показа результата
        </Toggle>
        <Tooltip text="Если по итогам рулетки нужно выполнить задание, оставьте ручное подтверждение в очереди Twitch." />
      </div>
      {info?.skipQueue ? (
        <p className="rt-issue">Twitch закрывает эту награду сразу. Автовозврат недоступен.</p>
      ) : !canManage ? (
        <p>Для автоматического подтверждения нужна созданная ботом награда и право на управление баллами канала.</p>
      ) : (
        !reaction.rouletteConfirm && <p>После выполнения задания подтвердите его самостоятельно в очереди Twitch.</p>
      )}
    </div>
  );
}

export function RewardRoulette({ r, info, change }: { r: Reward; info?: ChannelReward; change: (next: Reward) => void }) {
  const { config } = useAppState();
  return (
    <div className="rt-fields">
      <label className="rt-field">
        Какую рулетку запустить
        <select value={r.rouletteId} onChange={(e) => change({ ...withLink(r, e.target.value), enabled: r.enabled })}>
          <option value="">Не запускать</option>
          {config.roulettes.map((item) => {
            const used = config.rewards.find((x) => x.id !== r.id && x.rouletteId === item.id);
            return (
              <option key={item.id} value={item.id} disabled={!!used || r.response.media.enabled}>
                {item.name}
                {used ? ` · уже связана с «${used.rewardTitle}»` : ""}
              </option>
            );
          })}
        </select>
      </label>
      {!config.roulettes.length && <p>Сначала создайте рулетку в разделе «Рулетки».</p>}
      {r.response.media.enabled && <p>Чтобы использовать рулетку, выключите «Медиа на оверлей». Выбранный файл сохранится.</p>}
      {r.rouletteId && <Confirmation reaction={r} info={info} change={change} />}
    </div>
  );
}

export function RewardPanel({ r, goTo }: { r: Roulette; goTo: (id: string) => void }) {
  const { config, status, updateSection, onChanged } = useAppState();
  const [list, setList] = useState<ChannelReward[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const channel = status?.broadcaster.userId;
  useEffect(() => {
    let live = true;
    setError("");
    setList([]);
    if (channel)
      void api
        .rewardsChannel()
        .then((items) => {
          if (live) setList(items.sort((a, b) => a.cost - b.cost || a.title.localeCompare(b.title, "ru")));
        })
        .catch((e) => {
          if (live) setError(errText(e));
        });
    const off = onChanged("rewards", () => setRevision((v) => v + 1));
    return () => {
      live = false;
      off();
    };
  }, [channel, onChanged, revision]);
  const current = config.rewards.find((x) => x.rouletteId === r.id);
  const info = list.find((x) => x.id === current?.rewardId);
  const select = (id: string) =>
    updateSection("rewards", (prev) => {
      const clean = prev.map((x) => (x.rouletteId === r.id ? withLink(x, "") : x));
      const item = list.find((x) => x.id === id);
      if (!item) return clean;
      const existing = prev.find((x) => x.rewardId === id);
      if (existing?.rouletteId || existing?.response.media.enabled) return prev;
      const next = withLink({ ...(existing ?? defaultReward(id, item.title)), managed: item.isManaged, enabled: true }, r.id);
      return existing ? clean.map((x) => (x.id === existing.id ? next : x)) : [...clean, next];
    });
  const change = (next: Reward) => updateSection("rewards", (prev) => prev.map((x) => (x.id === next.id ? next : x)));
  return (
    <section className="rt-settings">
      <h3>
        Запуск за баллы канала{" "}
        <Tooltip text="Зритель вызывает награду, бот запускает рулетку. Имя рулетки и цена награды между собой не связаны." />
      </h3>
      <div className="rt-line rt-rewards">
        <select aria-label="Награда Twitch" value={current?.rewardId ?? ""} onChange={(e) => select(e.target.value)}>
          <option value="">Только вручную</option>
          {current && !info && <option value={current.rewardId}>{current.rewardTitle} · нет в списке</option>}
          {list.map((item) => {
            const rw = config.rewards.find((x) => x.rewardId === item.id);
            const used = config.roulettes.find((other) => other.id !== r.id && other.id === rw?.rouletteId);
            const paused = rw && !rw.enabled && (rw.response.chat.enabled || !!rw.rouletteId);
            const reason = used
              ? ` · уже связана с «${used.name}»`
              : rw?.response.media.enabled
                ? " · занята медиа"
                : paused
                  ? " · реакция выключена"
                  : rw && !rw.enabled
                    ? " · включить реакцию"
                    : "";
            return (
              <option key={item.id} value={item.id} disabled={!!used || rw?.response.media.enabled || paused}>
                {item.title} · {item.cost.toLocaleString("ru-RU")}
                {reason}
              </option>
            );
          })}
        </select>
        <Tool icon="refresh" label="Обновить награды" click={() => setRevision((n) => n + 1)} />
        <button onClick={() => goTo("rewards")}>
          <Icon name="channel-points" />
          Баллы канала
        </button>
      </div>
      {error && <p className="rt-issue">{error}</p>}
      {!channel ? (
        <p>Для привязки награды авторизуйте стримера. Запуск вручную доступен без Twitch.</p>
      ) : !status?.running ? (
        <p className="rt-issue">Для автоматического запуска включите бота.</p>
      ) : current && (!current.enabled || info?.isPaused || (info && !info.isEnabled)) ? (
        <p className="rt-issue">Награда или её реакция сейчас выключена.</p>
      ) : (
        <p>Запуск вручную остаётся доступен. Для награды с медиа сначала отключите медиа в разделе «Баллы канала».</p>
      )}
      {current && <Confirmation reaction={current} info={info} change={change} />}
      <p className="rt-note">Для баллов Twitch выбирайте задания на стриме без ставок и денежных призов.</p>
    </section>
  );
}
