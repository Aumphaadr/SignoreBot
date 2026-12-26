// Общий движок предпросмотра и Browser Source. Все позиции отсчитываются
// от оси указателя. Карточка движется по дуге, её поворот равен углу касательной.
globalThis.SignoreRoulette = (() => {
  const art = globalThis.SignoreRouletteArt;
  const Sound = globalThis.SignoreRouletteSound;
  const active = (r) => r.cells.filter((c) => c.enabled);
  const weight = (r, c) => (c.enabled ? (r.equal ? 1 : c.weight) : 0);
  const total = (r) => r.cells.reduce((n, c) => n + weight(r, c), 0);
  const chance = (r, c) => (weight(r, c) * 100) / (total(r) || 1);
  const percentage = (p) =>
    p > 0 && p < 0.01
      ? "< 0,01 %"
      : p < 100 && p > 99.99
        ? "> 99,99 %"
        : p.toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " %";
  const pictureId = (r, c) => (c.art === "inherit" ? r.common : c.art);
  const pinId = (r) => (r.pin === "theme" ? art.flavors[r.skin].pin : r.pin);
  const mod = (i, n) => ((i % n) + n) % n;

  function layout(tilt, width = 1200) {
    const angle = (tilt * Math.PI) / 180;
    const radius = angle ? width / (2 * Math.sin(Math.abs(angle))) : Infinity;
    const inner = radius - 136;
    const extra = angle ? inner - Math.sqrt(inner ** 2 - (width / 2) ** 2) : 0;
    return {
      width,
      height: 396 + extra,
      angle,
      radius,
      center: 194 + (angle < 0 ? extra : 0),
      pitch: 225,
      cellWidth: 204 - Math.abs(angle) * 24,
      cellHeight: 224 - Math.abs(angle) * 24,
    };
  }
  // Две концентрические дуги идут вдоль ячеек. У фона нет пустого
  // прямоугольника на внутренней стороне изгиба.
  function curve(stage, scenery, { width, height, center, angle, radius }) {
    if (!angle) return;
    const sign = Math.sign(angle);
    const edge = (d, reverse) => {
      const r = radius + sign * d;
      const y = center + sign * (radius - Math.sqrt(r * r - (width * width) / 4));
      const sweep = sign > 0 !== reverse ? 1 : 0;
      return `${reverse ? width : 0} ${y} A ${r} ${r} 0 0 ${sweep} ${reverse ? 0 : width} ${y}`;
    };
    const band = (d) => `M ${edge(d, false)} L ${edge(-d, true)} Z`;
    scenery.classList.add("curved");
    scenery.style.clipPath = `path("${band(136)}")`;
    const lines = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    lines.setAttribute("viewBox", `0 0 ${width} ${height}`);
    lines.setAttribute("class", "rim");
    for (const [d, color, size] of [
      [136, "var(--line)", 6],
      [136, "var(--edge)", 3],
      [130, "var(--line)", 1.5],
    ]) {
      const path = document.createElementNS(lines.namespaceURI, "path");
      path.setAttribute("d", `M ${edge(d, false)} M ${edge(-d, false)}`);
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", size);
      if (d === 130) path.setAttribute("stroke-dasharray", "4 4");
      lines.append(path);
    }
    stage.insertBefore(lines, scenery.nextSibling);
  }
  function position(geometry, offset) {
    const { width, pitch, angle } = geometry;
    if (!angle) return { x: pitch * offset, y: 0, degrees: 0 };
    const radius = width / (2 * Math.sin(angle));
    const a = (angle * offset * pitch * 2) / width;
    return { x: radius * Math.sin(a), y: radius * (1 - Math.cos(a)), degrees: (a * 180) / Math.PI };
  }
  // По возможности первый кадр совпадает с неподвижной лентой в редакторе.
  // Для длинных списков ограничиваем поправку, чтобы сохранить скорость.
  function distance(r, winner, count) {
    const sign = r.direction === "left" ? 1 : -1;
    const steps = Math.round(r.duration * 3.4 + 5);
    const half = Math.floor(count / 2);
    const delta = mod(sign * winner - steps + half, count) - half;
    return sign * (steps + (Math.abs(delta) <= 4 ? delta : 0));
  }
  // Для обоих направлений центр в конце соответствует offset=0.
  function motion(r, elapsed, steps) {
    const t = Math.max(0, Math.min(1, elapsed / (r.duration * 1000)));
    const remaining = (1 + 3 * t) * (1 - t) ** 3;
    return steps * remaining;
  }

  const visible = { opacity: 1, transform: "none" };
  const transforms = {
    fadeIn: "none", fadeOut: "none",
    fadeInLeft: "translateX(-100%)", fadeOutLeft: "translateX(-100%)",
    fadeInRight: "translateX(100%)", fadeOutRight: "translateX(100%)",
    fadeInTop: "translateY(-100%)", fadeOutTop: "translateY(-100%)",
    fadeInBottom: "translateY(100%)", fadeOutBottom: "translateY(100%)",
    scaleIn: "scale(0)", scaleOut: "scale(0)",
  };
  function transition(effect, seconds = 0.5) {
    const transform = transforms[effect];
    if (typeof transform !== "string") return { ms: 0 };
    return { ms: Math.round(Math.max(0.1, Math.min(2, seconds)) * 1000), hidden: { opacity: 0, transform } };
  }
  function timeline(r) {
    const a = r.animation ?? {};
    const enter = transition(a.enter, a.enterDuration);
    const exit = transition(a.exit, a.exitDuration);
    const resultAt = enter.ms + r.duration * 1000;
    const exitAt = resultAt + r.hold * 1000;
    return { enter, exit, resultAt, exitAt, endAt: exitAt + exit.ms };
  }

  let css, icons;
  function configure(style, paths) {
    css = style;
    icons = paths;
  }

  function illustration(id) {
    return art.picture(id, icons);
  }
  function paint(node, id, url) {
    if (id.startsWith("media:")) {
      const img = new Image();
      img.src = url(id.slice(6));
      img.alt = "";
      node.replaceChildren(img);
    } else {
      // Только статические SVG из ресурсов приложения.
      node.innerHTML = illustration(id);
    }
  }
  function initialize(host) {
    const root = host.shadowRoot || host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = css;
    root.replaceChildren(style);
    return root;
  }
  function face(node, r, c, url, missing = new Set()) {
    const card = document.createElement("div");
    card.className = "face " + (c.cover ? "cover" : "");
    card.innerHTML = '<div class="shine"></div>';
    const id = pictureId(r, c);
    const show = id !== "none" && !missing.has(id);
    if (show) {
      const box = document.createElement("div");
      box.className = "art";
      paint(box, id, url);
      card.append(box);
    } else card.classList.add("onlyText");
    if (!c.hideText || !show) {
      const caption = document.createElement("div");
      caption.className = "caption";
      caption.textContent = c.text;
      caption.style.fontFamily = r.cellFont;
      card.append(caption);
    } else card.classList.add("onlyArt");
    if (r.showOdds) {
      const odds = document.createElement("span");
      odds.className = "odds";
      odds.textContent = percentage(chance(r, c));
      card.append(odds);
    }
    node.replaceChildren(card);
  }
  function fit(el) {
    if (!el || !el.clientHeight) return;
    el.style.removeProperty("font-size");
    el.parentElement.classList.remove("dense");
    const tooBig = () => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    if (!tooBig()) return;
    let hi = parseFloat(getComputedStyle(el).fontSize),
      lo = 4;
    el.parentElement.classList.add("dense");
    for (let i = 0; i < 6; i++) {
      const size = (lo + hi) / 2;
      el.style.fontSize = size + "px";
      if (tooBig()) hi = size;
      else lo = size;
    }
    el.style.fontSize = lo + "px";
  }
  function sample(host, r, c, url) {
    const root = initialize(host);
    const box = document.createElement("div");
    box.className = "sample theme " + r.skin + (r.showOdds ? " hasOdds" : "");
    root.append(box);
    const loader = new globalThis.SignoreFonts(url);
    loader.resolve([r.cellFont]).then((fonts) => {
      if (!box.isConnected) return;
      box.style.fontFamily = fonts.base;
      face(box, { ...r, cellFont: fonts.families[0] }, c, url);
      fit(box.querySelector(".caption"));
    });
    return () => loader.release();
  }

  class Player {
    constructor(host, url, overlay = false) {
      this.host = host;
      this.url = url;
      this.overlay = overlay;
      this.root = initialize(host);
      this.stage = document.createElement("div");
      this.stage.id = "stage";
      this.stage.innerHTML =
        '<div id="scenery"></div><div id="strip"><div id="track"></div></div><div id="pin"></div><div id="test"></div><div id="verdict"></div>';
      // Переход сдвигает весь источник, сохраняя масштаб ленты при изменении размеров.
      this.layer = document.createElement("div");
      this.layer.id = "presentation";
      this.layer.append(this.stage);
      this.root.append(this.layer);
      this.track = this.root.getElementById("track");
      this.pin = this.root.getElementById("pin");
      this.label = this.root.getElementById("verdict");
      this.sound = new Sound(url);
      this.fonts = new globalThis.SignoreFonts(url);
      this.missing = new Set();
      this.resize = new ResizeObserver(() => this.scale());
      this.resize.observe(host);
    }

    async prepare(r, sound, strict = false, showLabel = false) {
      this.cells = active(r);
      this.stage.className = "theme " + r.skin + (r.showOdds ? " hasOdds" : "");
      this.root.getElementById("scenery").innerHTML = art.scenery(r.skin);
      this.geometry = layout(r.tilt, this.host.clientWidth < 750 ? 850 : 1200);
      curve(this.stage, this.root.getElementById("scenery"), this.geometry);
      this.scale();
      if (sound && !this.overlay) this.sound.unlock();
      if (sound) this.sound.prepare(r);
      const images = new Set([pinId(r), ...this.cells.map((c) => pictureId(r, c))]);
      const [fonts] = await Promise.all([
        this.fonts.resolve([r.cellFont, r.resultFont], strict),
        ...[...images]
          .filter((id) => id.startsWith("media:"))
          .map(async (id) => {
            const image = new Image();
            image.src = this.url(id.slice(6));
            try {
              await image.decode();
            } catch {
              this.missing.add(id);
            }
          }),
      ]);
      if (this.dead) return;
      this.r = { ...r, cellFont: fonts.families[0] };
      this.fontFailed = fonts.failed;
      this.stage.style.fontFamily = fonts.base;
      this.label.style.fontFamily = fonts.families[1];
      if (
        strict &&
        (this.cells.length < 2 ||
          !this.host.clientWidth ||
          !this.host.clientHeight ||
          this.cells.some((c) => c.hideText && this.missing.has(pictureId(r, c))))
      ) {
        throw Error("Нет изображения или источник скрыт");
      }
      const marker = this.missing.has(pinId(r)) ? "notch" : pinId(r);
      this.pin.className = marker === "notch" ? "notch" : "";
      paint(this.pin, marker, this.url);
      if (!this.cells.length) {
        this.label.textContent = "Добавьте ячейки";
        return;
      }
      this.cards = new Map();
      this.tiles = Array.from({ length: 9 }, () => {
        const node = document.createElement("div");
        node.className = "tile";
        const { cellWidth, cellHeight, width, center } = this.geometry;
        Object.assign(node.style, {
          width: cellWidth + "px",
          height: cellHeight + "px",
          left: (width - cellWidth) / 2 + "px",
          top: center - cellHeight / 2 + "px",
        });
        this.track.append(node);
        return node;
      });
      this.move(0, 0);
      if (showLabel) this.verdict(this.cells[0].text);
    }

    verdict(text) {
      this.label.textContent = "Выпало: " + text;
      for (let px = 21; this.label.offsetHeight > 60 && px >= 8; --px) this.label.style.fontSize = px + "px";
      const { angle, radius, center, height } = this.geometry;
      if (angle > 0) {
        const inner = radius - 136;
        const delta = inner - Math.sqrt(inner ** 2 - (this.label.offsetWidth / 2) ** 2);
        this.label.style.bottom = Math.max(4, height - center - 146 - delta - this.label.offsetHeight) + "px";
      }
    }

    scale() {
      if (!this.geometry || this.dead) return;
      const { height, width, center } = this.geometry;
      const w = this.host.clientWidth;
      const k = this.overlay ? Math.min(w / width, this.host.clientHeight / height) : w / width;
      if (!this.overlay) this.host.style.height = Math.ceil(k * height) + "px";
      Object.assign(this.stage.style, {
        width: width + "px",
        height: height + "px",
        left: (w - k * width) / 2 + "px",
        top: this.overlay ? (this.host.clientHeight - k * height) / 2 + "px" : "0",
        transform: "scale(" + k + ")",
      });
      this.pin.style.top = center - 191 + "px";
      if (!this.geometry.angle) Object.assign(this.root.getElementById("scenery").style, { top: "57px", bottom: "63px" });
    }

    // Девять мест переиспользуются. Вне кадра меняется содержимое, в кадре только transform.
    move(shift, winner) {
      const center = Math.round(-shift);
      for (let i = center - 4; i <= center + 4; i++) {
        const tile = this.tiles[mod(i, 9)];
        const offset = shift + i;
        const c = this.cells[mod(winner + i, this.cells.length)];
        if (tile.dataset.cell !== c.id) {
          tile.dataset.cell = c.id;
          const ready = this.cards.get(c.id);
          if (ready) tile.replaceChildren(ready.cloneNode(true));
          else {
            face(tile, this.r, c, this.url, this.missing);
            fit(tile.querySelector(".caption"));
            this.cards.set(c.id, tile.firstElementChild.cloneNode(true));
          }
        }
        const { x, y, degrees } = position(this.geometry, offset);
        tile.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${degrees}deg)`;
      }
    }

    play(winnerId, elapsed, sound, source, report) {
      const r = this.r;
      const winner = this.cells.findIndex((c) => c.id === winnerId);
      if (this.dead || winner < 0) return;
      this.stage.style.visibility = "visible";
      const badge = { test: "ТЕСТ В OBS", probe: "ПРОБА", replay: "ПОВТОР" }[source];
      this.root.getElementById("test").textContent = badge || "";
      const { enter, exit, resultAt, exitAt, endAt } = timeline(r);
      const start = performance.now() - elapsed;
      // Переподключившийся источник продолжает с текущего места, включая середину перехода.
      if (elapsed < enter.ms) {
        const entering = this.layer.animate([enter.hidden, visible], {
          duration: enter.ms, easing: "ease-out", fill: "backwards",
        });
        entering.startTime = start;
      }
      let leaving;
      if (exit.ms) {
        leaving = this.layer.animate([visible, exit.hidden], {
          duration: exit.ms, delay: exitAt, easing: "ease-in", fill: "forwards",
        });
        leaving.startTime = start;
      }
      const steps = distance(r, winner, this.cells.length);
      const first = motion(r, elapsed - enter.ms, steps);
      this.move(first, winner);
      let slot = Math.round(first);
      let startSound = sound && elapsed < resultAt;
      const frame = (now) => {
        if (this.dead) return;
        const t = now - start;
        if (t < enter.ms) {
          this.frame = requestAnimationFrame(frame);
          return;
        }
        if (startSound && t < resultAt) this.sound.play(r, "background");
        startSound = false;
        const shift = motion(r, t - enter.ms, steps);
        this.move(shift, winner);
        if (Math.round(shift) !== slot) {
          slot = Math.round(shift);
          if (sound) this.sound.play(r, "tick");
          const sign = r.direction === "left" ? 1 : -1;
          this.pin.getAnimations().forEach((x) => x.cancel());
          this.pin.animate(
            [
              { transform: "rotate(0)" },
              { transform: `rotate(${sign * 16}deg)`, offset: 0.21 },
              { transform: `rotate(${-sign * 4}deg)`, offset: 0.65 },
              { transform: "rotate(0)" },
            ],
            { duration: 148, easing: "ease-out" },
          );
        }
        if (t < resultAt) {
          this.frame = requestAnimationFrame(frame);
          return;
        }
        this.sound.fade();
        if (sound && elapsed < resultAt) this.sound.play(r, "finish");
        this.stage.classList.add("result");
        this.tiles[0].classList.add("picked");
        this.verdict(this.cells[winner].text);
        // Подтверждение после кадра с итогом, а не при получении сообщения.
        this.frame = requestAnimationFrame(() => {
          if (this.dead) return;
          report("shown");
          this.timer = setTimeout(() => {
            report("finished");
            // После локальной пробы вернём результат в редактор. В OBS источник остаётся пустым.
            if (!this.dead && source === "probe" && leaving) {
              this.timer = setTimeout(() => leaving.cancel(), 350);
            }
          }, Math.max(0, endAt - (performance.now() - start)));
        });
      };
      this.frame = requestAnimationFrame(frame);
    }

    dispose() {
      this.dead = true;
      cancelAnimationFrame(this.frame);
      clearTimeout(this.timer);
      this.resize.disconnect();
      this.fonts.release();
      this.sound.dispose();
      this.layer.getAnimations().forEach((a) => a.cancel());
      this.layer.remove();
    }
  }

  function output(host, url) {
    let current;
    const stop = () => {
      current?.player.dispose();
      current = null;
    };
    return {
      stop,
      async receive(msg, ack) {
        if (msg.command === "roulettePrepare") {
          stop();
          const player = new Player(host, url, true);
          const item = { id: msg.id, player, source: msg.source };
          current = item;
          player.stage.style.visibility = "hidden";
          try {
            await player.prepare(msg.roulette, true, true);
            if (current === item) ack("ready");
          } catch {
            if (current === item) {
              stop();
              ack("error");
            }
          }
        } else if (msg.id === current?.id) {
          if (msg.command === "rouletteStart") {
            current.player.play(msg.winner, msg.elapsedMs, msg.sound, current.source, (phase) => {
              ack(phase);
              if (phase === "finished") stop();
            });
          } else if (msg.command === "rouletteStop") stop();
        }
      },
    };
  }
  return {
    Player,
    Sound,
    configure,
    output,
    illustration,
    sample,
    pinId,
    pictureId,
    chance,
    percentage,
    layout,
    position,
    distance,
    motion,
    timeline,
    skins: art.flavors,
    names: art.names,
  };
})();
