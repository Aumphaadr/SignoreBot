import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Roulette, RouletteCell, Spin } from "../../api";
import Icon, { type IconName } from "../Icon";
import Tooltip from "../Tooltip";
import { kit, type Url } from "./model";

export function Toggle({
  value,
  set,
  children,
  label,
  disabled,
}: {
  value: boolean;
  set: (v: boolean) => void;
  children?: ReactNode;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <label className="toggle-label">
      <span className="toggle-switch">
        <input type="checkbox" aria-label={label} checked={value} disabled={disabled} onChange={(e) => set(e.target.checked)} />
        <span className="toggle-slider" />
      </span>
      {children}
    </label>
  );
}

export function Tool({
  icon,
  label,
  click,
  disabled,
  danger,
}: {
  icon: IconName;
  label: string;
  click: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <Tooltip text={label} inline>
      <button
        type="button"
        className={`rt-tool${danger ? " rt-danger" : ""}`}
        aria-label={label}
        disabled={disabled}
        onClick={click}
      >
        <Icon name={icon} size={17} />
      </button>
    </Tooltip>
  );
}

export function Picture({ id, url }: { id: string; url: Url }) {
  if (id.startsWith("media:")) return <img loading="lazy" src={url(id.slice(6))} alt="" />;
  const svg = kit.illustration(id);
  // Только встроенные рисунки и пиктограммы из локального каталога.
  return svg ? <span className="rt-art" dangerouslySetInnerHTML={{ __html: svg }} /> : <Icon name="image" size={22} />;
}

export function Preview({
  r,
  url,
  spin,
  showLabel = false,
  onFinish,
}: {
  r: Roulette;
  url: Url;
  spin?: Spin;
  showLabel?: boolean;
  onFinish?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [fontFailed, setFontFailed] = useState(false);
  const props = useRef({ r, spin, onFinish });
  props.current = { r, spin, onFinish };
  // Часы, события очереди и ответы автосохранения не перезапускают ленту.
  const key = spin?.winner ? spin.id : JSON.stringify(r);
  useLayoutEffect(() => {
    const { r, spin } = props.current;
    const player = new kit.Player(ref.current!, url);
    let stopped = false;
    const local = spin?.source === "probe";
    const start = performance.now();
    void player.prepare(r, local, false, showLabel && !spin).then(() => {
      if (stopped) return;
      setFontFailed(player.fontFailed);
      if (!spin?.winner) return;
      player.play(spin.winner, local ? 0 : spin.elapsedMs + performance.now() - start, local, spin.source, (phase) => {
        if (phase === "finished") props.current.onFinish?.();
      });
    });
    return () => {
      stopped = true;
      player.dispose();
    };
  }, [key, url, showLabel]);
  return (
    <>
      <div className="rt-stage" ref={ref} />
      {fontFailed && (
        <small className="rt-issue" role="status">
          Не удалось загрузить шрифт. Вместо него используется Jost.
        </small>
      )}
    </>
  );
}

export function Sample({ r, cell, url }: { r: Roulette; cell: RouletteCell; url: Url }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    return kit.sample(ref.current!, r, cell, url);
  }, [r, cell, url]);
  return <div className="rt-sample" ref={ref} />;
}

export function Swatch({ skin, url }: { skin: string; url: Url }) {
  const theme = kit.skins[skin];
  return (
    <span aria-hidden className={`rt-swatch rt-${skin}`}>
      {[theme.card, theme.pin === "notch" ? "cup" : theme.pin, "star"].map((id, i) => (
        <span key={i}>
          <Picture id={id} url={url} />
        </span>
      ))}
    </span>
  );
}
