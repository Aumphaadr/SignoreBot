import { useEffect, useRef } from "react";
import type { ChatStyle } from "../../api";
import Icon from "../Icon";
import { demoAssets, demoRows, filterDemo } from "./examples";
import { chatFrameUrl, type Layer } from "./layer";

const pictures = import.meta.glob<string>("./thumbnails/*.webp", { eager: true, import: "default" });
const width = 400, height = 220;

// User styles have no bundled picture. Mount their isolated miniature only while the card is on screen.
function CustomPicture({ style, port }: {style: ChatStyle; port: number}) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const area = box.current!, surface = canvas.current!;
    const resize = () => { surface.style.transform = "scale(" + area.clientWidth / width + ")"; };
    const observer = new ResizeObserver(resize);
    observer.observe(area); resize();
    let layer: Layer | undefined;
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) { layer?.destroy(); layer = undefined; return; }
      if (layer) return;
      layer = new window.SignoreChatLayer(surface, chatFrameUrl(port), () => {}, demoAssets);
      const now = Date.now();
      const options = { ...style.settings, motion: false, delay: 0, ttl: 0 };
      layer.configure({ style: { ...style, settings: options } },
        { rows: filterDemo(demoRows("conversation", now), options).slice(-3), now, generation: 1, moderation: 0 });
    });
    visibility.observe(area);
    return () => { visibility.disconnect(); observer.disconnect(); layer?.destroy(); };
  }, [style, port]);
  return <div ref={box} className="co-picture" aria-hidden="true" inert><div ref={canvas} className="co-miniature" style={{width, height}} /></div>;
}

export default function StyleCard({ style, builtin, active, port, select, open, duplicate, edit, remove }: {
  style: ChatStyle; builtin: boolean; active: boolean; port: number; select?: () => void; open: () => void; duplicate: () => void; edit: () => void; remove: () => void;
}) {
  const picture = builtin && pictures["./thumbnails/" + style.id + ".webp"];
  return <article className={"co-tile" + (active ? " co-active" : "")}>
    <button type="button" className="co-open" onClick={select ?? open} aria-pressed={select ? active : undefined}
      aria-label={(select ? "Выбрать пресет «" : "Посмотреть пресет «") + style.name + "»"} />
    {picture ? <img className="co-picture" loading="lazy" src={picture} alt="" /> : <CustomPicture style={style} port={port} />}
    {active && <span className="co-on-air"><Icon name="check" /> На оверлее</span>}
    <div className="co-tile-footer">
      <span className="co-tile-name" aria-hidden="true">{style.name}</span>
      <div className="co-tile-actions">
        {select && <button aria-label={"Посмотреть пресет «" + style.name + "»"} title="Предпросмотр и код" onClick={open}><Icon name="eye" /></button>}
        <button aria-label={"Создать копию «" + style.name + "»"} title="Создать копию" onClick={duplicate}><Icon name="copy" /></button>
        {!builtin && <><button aria-label={"Редактировать «" + style.name + "»"} title="Редактировать" onClick={edit}><Icon name="pencil" /></button>
          <button aria-label={"Удалить «" + style.name + "»"} title="Удалить" onClick={remove}><Icon name="trash" /></button></>}
      </div>
    </div>
  </article>;
}
