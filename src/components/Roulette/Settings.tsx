import { useEffect, useMemo, useState } from "react";
import { errText, type Roulette } from "../../api";
import { MEDIA_ENTER_ANIMATIONS, MEDIA_EXIT_ANIMATIONS } from "../../api/defaults";
import FontPicker from "../Common/FontPicker";
import { pickAndImport, useMediaFiles } from "../Common/mediaFiles";
import Icon from "../Icon";
import { NOTIFICATION_TYPES, useNotification } from "../Notification";
import Tooltip from "../Tooltip";
import type { Edit, Patch } from "./Cells";
import { Picture, Swatch, Tool, Toggle } from "./Controls";
import { effects, kit, soundNames, type Track, type Url } from "./model";

type Props = { r: Roulette; patch: Patch; url: Url };

export function Design({ r, patch, url, edit }: Props & { edit: (edit: Edit) => void }) {
  const { files, reload } = useMediaFiles();
  const seconds = (key: "duration" | "hold" | "delay", label: string, min: number, max: number) => (
    <label className="rt-field">
      {label}
      <select value={r[key]} onChange={(e) => patch({ [key]: Number(e.target.value) })}>
        {Array.from({ length: max - min + 1 }, (_, i) => (
          <option value={i + min} key={i}>
            {i + min === 0 ? "Без задержки" : `${i + min} с`}
          </option>
        ))}
      </select>
    </label>
  );
  const transition = (phase: "enter" | "exit") => {
    const entering = phase === "enter";
    const duration = entering ? "enterDuration" : "exitDuration";
    const options = entering ? MEDIA_ENTER_ANIMATIONS : MEDIA_EXIT_ANIMATIONS;
    const a = r.animation;
    const disabled = a[phase] === "none";
    return (
      <div className="rt-field">
        <div className="rt-line">
          <label htmlFor={"rt-" + phase}>{entering ? "Появление рулетки" : "Исчезновение рулетки"}</label>
          <Tooltip
            text={entering
              ? "После задержки появится вся рулетка. Вращение и его звук начнутся, когда она займёт своё место."
              : "Рулетка начнёт исчезать после показа результата. Следующий запуск в очереди дождётся конца анимации."}
          />
        </div>
        <select
          id={"rt-" + phase}
          value={a[phase]}
          onChange={(e) => patch({ animation: { ...a, [phase]: e.target.value } })}
        >
          {options.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
        <div className="rt-angle">
          <input
            type="range"
            aria-label={entering ? "Длительность появления, с" : "Длительность исчезновения, с"}
            disabled={disabled}
            min={0.1}
            max={2}
            step={0.1}
            value={a[duration]}
            onChange={(e) => patch({ animation: { ...a, [duration]: Number(e.target.value) } })}
          />
          <output>{disabled ? "—" : a[duration].toFixed(1).replace(".", ",") + " с"}</output>
        </div>
      </div>
    );
  };
  return (
    <section className="rt-settings">
      <div className="rt-line rt-between">
        <h3>Оформление ленты</h3>
        <small>Смена темы сохранит ячейки, веса и звук</small>
      </div>
      <div className="rt-skins">
        {Object.entries(kit.skins).map(([id, f]) => (
          <button key={id} onClick={() => patch({ skin: id })} aria-pressed={id === r.skin}>
            <Swatch skin={id} url={url} />
            <span>
              {f.name} {id === r.skin && <Icon name="check" />}
            </span>
          </button>
        ))}
      </div>
      <div className="rt-form">
        <div className="rt-field">
          Направление
          <div className="rt-directions">
            <button aria-pressed={r.direction === "right"} onClick={() => patch({ direction: "right" })}>
              Слева направо <Icon name="arrow-right" />
            </button>
            <button aria-pressed={r.direction === "left"} onClick={() => patch({ direction: "left" })}>
              <Icon name="arrow-left" /> Справа налево
            </button>
          </div>
        </div>
        <div className="rt-field">
          <div>
            Наклон крайних ячеек{" "}
            <Tooltip text="Знак угла меняет изгиб ленты. При 0° лента прямая. В центре ячейка всегда стоит ровно." />
          </div>
          <div className="rt-angle">
            <input
              type="range"
              min={-35}
              max={35}
              step={1}
              aria-label="Наклон крайних ячеек"
              value={r.tilt}
              onChange={(e) => patch({ tilt: Number(e.target.value) })}
            />
            <output>{r.tilt}°</output>
            <Tool icon="undo" label="Выпрямить ленту" click={() => patch({ tilt: 0 })} disabled={!r.tilt} />
          </div>
        </div>
        <FontPicker
          key={"cell-" + r.id}
          label="Шрифт ячеек"
          value={r.cellFont}
          onChange={(cellFont) => patch({ cellFont })}
          files={files}
          reload={reload}
        />
        <FontPicker
          key={"result-" + r.id}
          label="Шрифт плашки «Выпало»"
          value={r.resultFont}
          onChange={(resultFont) => patch({ resultFont })}
          files={files}
          reload={reload}
        />
      </div>
      <div className="rt-times">
        {seconds("duration", "Вращение", 1, 15)}
        {seconds("hold", "Показ результата", 1, 15)}
        {seconds("delay", "Задержка перед стартом", 0, 10)}
      </div>
      <div className="rt-form">
        {transition("enter")}
        {transition("exit")}
      </div>
      <div className="rt-line rt-prefs">
        <button onClick={() => edit({ target: "pin" })}>
          <span>
            <Picture id={kit.pinId(r)} url={url} />
          </span>
          Указатель <Icon name="pencil" />
        </button>
        <button onClick={() => edit({ target: "common" })}>
          <span>
            <Picture id={r.common} url={url} />
          </span>
          Общая картинка <Icon name="pencil" />
        </button>
        <Toggle value={r.showOdds} set={(showOdds) => patch({ showOdds })}>
          Шансы на ленте
        </Toggle>
      </div>
    </section>
  );
}

export function SoundPanel({ r, patch, url, busy }: Props & { busy: boolean }) {
  const { files, reload } = useMediaFiles();
  const { showNotification } = useNotification();
  const audio = useMemo(() => new kit.Sound(url), [url]);
  const [listening, setListening] = useState<Track | null>(null);
  const stop = () => {
    audio.stop();
    setListening(null);
  };
  useEffect(() => {
    setListening(null);
    return () => audio.dispose();
  }, [audio, busy, r.id, r.muted]);
  useEffect(() => {
    if (listening) audio.setVolume(r, listening);
  }, [audio, r, listening]);
  const choose = (track: Track, effect: string) => {
    stop();
    patch({ [track]: { ...r[track], effect } });
  };
  const upload = async (track: Track) => {
    try {
      const [file] = await pickAndImport("audio", showNotification);
      if (file) {
        void reload();
        choose(track, "media:" + file.name);
      }
    } catch (e) {
      showNotification(errText(e), NOTIFICATION_TYPES.ERROR);
    }
  };
  const play = (track: Track) => {
    stop();
    if (listening === track) return;
    if (r.muted || !r.volume) {
      showNotification("Включите звук под лентой.", NOTIFICATION_TYPES.WARNING);
      return;
    }
    if (!r[track].volume) {
      showNotification("Увеличьте громкость этой дорожки.", NOTIFICATION_TYPES.WARNING);
      return;
    }
    setListening(track);
    audio.audition(r, track, (ok) => {
      stop();
      if (!ok) showNotification("Не удалось воспроизвести звук.", NOTIFICATION_TYPES.ERROR);
    });
  };
  const sounds = files.filter((f) => f.kind === "audio");
  return (
    <section className="rt-settings">
      <h3>Звук рулетки</h3>
      {(Object.keys(effects) as Track[]).map((track) => {
        const a = r[track],
          name = soundNames[track];
        return (
          <div key={track} className="rt-sound">
            <strong>{name}</strong>
            <select aria-label={name} value={a.effect} onChange={(e) => choose(track, e.target.value)}>
              {Object.entries(effects[track]).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
              {a.effect.startsWith("media:") && !sounds.some((f) => "media:" + f.name === a.effect) && (
                <option value={a.effect}>Нет файла · {a.effect.slice(6)}</option>
              )}
              {sounds.length > 0 && (
                <optgroup label="Медиа">
                  {sounds.map((f) => (
                    <option key={f.name} value={"media:" + f.name}>
                      {f.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button onClick={() => void upload(track)}>
              <Icon name="upload" />
              Свой файл
            </button>
            <div className="rt-angle">
              <input
                type="range"
                aria-label={`Громкость · ${name}`}
                min={0}
                max={100}
                value={a.volume}
                onChange={(e) => patch({ [track]: { ...a, volume: Number(e.target.value) } })}
              />
              <output>{a.volume} %</output>
            </div>
            <Tool
              icon={listening === track ? "stop" : "play"}
              label={`${listening === track ? "Остановить" : "Прослушать"} · ${name}`}
              disabled={a.effect === "off" || busy}
              click={() => play(track)}
            />
          </div>
        );
      })}
      <p>
        При прослушивании встроенный щелчок звучит трижды, свой файл — один раз целиком.
        Во время вращения фон повторяется до остановки ленты и плавно затихает.
        Для щелчка лучше выбрать короткий звук до 0,15 с. Общая громкость находится под лентой.
      </p>
    </section>
  );
}
