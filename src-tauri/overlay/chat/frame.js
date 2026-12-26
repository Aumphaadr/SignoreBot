// Этот код работает только внутри отдельного документа слоя чата.
(() => {
  const root = document.querySelector("#chat");
  const log = document.querySelector("#log");
  const builtIn = document.getElementById("builtin-code");
  const rowElements = new Set("article section div header aside blockquote p span b strong em small time".split(" "));
  const frameElements = new Set("section div header footer span b strong small".split(" "));
  const rowSlots = new Set(["name", "badges", "message", "reply", "time", "event"]);
  const frameSlots = new Set(["log", "title", "count"]);
  const fallbackFamilies = { "sans-serif": "Roboto", serif: "Noto Serif", monospace: "Source Code Pro" };
  const loadedFonts = new Set(), failedFonts = new Set();
  const nodes = new Map();
  const clock = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
  let template, assets, port, lastRows = [];
  let viewport = root, frameTitle, frameCount;
  function report(type, details = {}) { const message = { studio: "chat-presets-v1", type, ...details };
    if (port) port.postMessage(message); else parent.postMessage(message, "*"); }

  function parseTemplate(html, isFrame = false) {
    const source = document.createElement("template");
    source.innerHTML = html.trim(); // Разметка автора. Данные зрителей заполняются при отрисовке.
    const roots = [...source.content.childNodes].filter(n => n.nodeType !== 8 && (n.nodeType !== 3 || n.textContent.trim()));
    if (!isFrame && (roots.length !== 1 || roots[0].nodeType !== 1)) throw Error("Шаблону строки нужен один корневой элемент.");
    const elements = isFrame ? frameElements : rowElements;
    const slots = isFrame ? frameSlots : rowSlots;
    const seen = new Set();
    for (const el of source.content.querySelectorAll("*")) {
      if (!elements.has(el.localName)) throw Error("В шаблоне недоступен элемент <" + el.localName + ">.");
      for (const attr of el.attributes) {
        const ornament = isFrame && (attr.name === "data-ornament" || (attr.name === "aria-hidden" && attr.value === "true"));
        if (!ornament && !["class", "data-slot"].includes(attr.name)) throw Error("В шаблоне недоступен атрибут " + attr.name + ".");
      }
      if (!el.hasAttribute("data-slot")) continue;
      const slot = el.dataset.slot;
      if (!slots.has(slot) || seen.has(slot)) throw Error("Неизвестный или повторный слот: " + slot);
      if (el.childNodes.length || (!isFrame && el === roots[0])) throw Error("Каждому слоту нужен отдельный пустой элемент.");
      if (slot === "log" && el.localName !== "div") throw Error('Для ленты нужен <div data-slot="log"></div>.');
      seen.add(slot);
    }
    const requiredSlot = isFrame ? "log" : "message";
    if (!seen.has(requiredSlot)) throw Error('Добавьте пустой элемент с data-slot="' + requiredSlot + '".');
    return isFrame ? source.content : roots[0];
  }

  function installFrame(html) {
    if (html?.trim()) {
      root.replaceChildren(parseTemplate(html, true));
      viewport = root.querySelector('[data-slot="log"]');
      viewport.append(log);
      frameTitle = root.querySelector('[data-slot="title"]');
      frameCount = root.querySelector('[data-slot="count"]');
    }
    let pending = false;
    const requestLayout = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; layout(); });
    };
    new ResizeObserver(requestLayout).observe(viewport);
    document.fonts.addEventListener("loadingdone", requestLayout);
    log.addEventListener("load", requestLayout, true);
  }

  // Existing strawberry copies use a text heart. Some OBS font backends
  // reserve an advance for that character even when they have no glyph to paint.
  function restoreMissingHeart() {
    const heart = root.querySelector('.heart[data-ornament][aria-hidden="true"]');
    if (!heart || heart.childElementCount || heart.textContent !== "♥") return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    const style = getComputedStyle(heart);
    context.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    const ink = context.measureText("♥");
    if (ink.actualBoundingBoxAscent === 0 && ink.actualBoundingBoxDescent === 0) {
      heart.setAttribute("data-missing-heart", "");
    }
  }

  function portableStack(family) {
    const names = family.split(",").map(name => name.trim().replace(/^["']|["']$/g, "").toLowerCase());
    const preferred = fallbackFamilies[names.at(-1)];
    const fallback = loadedFonts.has(preferred) ? preferred
      : loadedFonts.has("Jost") ? "Jost" : loadedFonts.values().next().value;
    return names.includes(fallback.toLowerCase()) ? "" : family + ', "' + fallback + '"';
  }

  // Read the cascade without our last resort. A variable can resolve to a
  // different list on every row or after a resize. Batch reads before writes.
  function updateFontFallbacks() {
    if ((builtIn && !failedFonts.size) || !loadedFonts.size) return;
    const targets = new Set(frameCount ? [frameCount] : []);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (node.data.trim()) targets.add(node.parentElement);
    }
    const html = document.documentElement;
    if (document.querySelector("[data-sb-font]")) html.setAttribute("data-sb-measure", "");
    const stacks = new Map();
    const updates = new Map();
    for (const el of targets) {
      const family = getComputedStyle(el).fontFamily;
      if (!stacks.has(family)) stacks.set(family, family && portableStack(family));
      updates.set(el, stacks.get(family));
    }
    for (const [el, stack] of updates) {
      if (el.style.getPropertyValue("--sb-font-stack") === stack) continue;
      el.style.setProperty("--sb-font-stack", stack);
      el.toggleAttribute("data-sb-font", Boolean(stack));
    }
    html.removeAttribute("data-sb-measure");
  }

  function setFrameColor(property, hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex) || root.style.getPropertyValue(property) === hex) return;
    const linear = [1, 3, 5].map(i => {
      const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    const luminance = .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
    root.style.setProperty(property, hex);
    root.style.setProperty(property + "-ink", luminance > .179 ? "#000" : "#fff");
    const onDark = luminance < .22 ? `color-mix(in srgb, ${hex} 45%, white)` : hex;
    root.style.setProperty(property + "-on-dark", onDark);
  }

  function asset(key, label, cls, animated) {
    const item = typeof key === "string" ? assets[key] : key;
    if (!item?.image || (cls === "gif" && !animated && !item.still)) return document.createTextNode(label);
    const img = document.createElement("img");
    img.className = cls;
    img.alt = label;
    img.src = animated ? item.image : (item.still || item.image);
    img.addEventListener("error", () => img.replaceWith(document.createTextNode(label)), { once: true });
    return img;
  }

  function slot(row, name, content) {
    const el = row.querySelector('[data-slot="' + name + '"]');
    if (!el) return;
    if (typeof content === "string") el.textContent = content;
    else el.replaceChildren(...content);
    el.hidden = !el.hasChildNodes();
  }

  function paint(entry, opts) {
    const row = template.cloneNode(true);
    const { user, reply } = entry;
    Object.assign(row.dataset, {
      id: entry.id, from: user.login, userId: user.id, kind: entry.kind,
      reply: String(Boolean(reply)), timestamp: String(entry.timestamp), toHost: String(entry.toHost)
    });
    const color = /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : "#a49aec";
    row.style.setProperty("--nick", color);
    // У производных цветов контраст и с тёмной, и со светлой подложкой.
    const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
    const mix = (to, amount) => "rgb(" + rgb.map(c => Math.round(c + (to - c) * amount)).join(",") + ")";
    row.style.setProperty("--nick-light", mix(255, .46));
    row.style.setProperty("--nick-dark", mix(0, .56));
    slot(row, "name", user.name?.trim() || user.login || "");
    slot(row, "time", opts.time ? clock.format(entry.timestamp) : "");
    const time = row.querySelector('time[data-slot="time"]');
    if (time) time.dateTime = new Date(entry.timestamp).toISOString();
    slot(row, "badges", opts.badges ? user.badges.map(b => asset(b.asset, b.label, "badge", false)) : []);
    slot(row, "event", entry.label || "");
    slot(row, "reply", reply ? "↳ " + reply.name + (reply.text ? " · " + reply.text : "") : "");
    slot(row, "message", entry.fragments.map(f => {
      if (f.type === "mention") {
        const el = document.createElement("span");
        el.className = f.toHost ? "mention to-host" : "mention";
        el.textContent = f.text;
        return el;
      }
      if (f.type === "emote" || f.type === "gif") return asset(f.asset, f.text, f.type, opts.motion);
      return document.createTextNode(f.text || "");
    }));
    return row;
  }

  function reportFit(clipped) {
    if (log.dataset.clipped !== String(clipped)) {
      log.dataset.clipped = String(clipped);
      report("fit", { clipped });
    }
  }

  function lastMessageClipped(row) {
    if (!row || (row.scrollHeight <= row.clientHeight + 1 && log.offsetHeight <= viewport.clientHeight + 1)) return false;
    const slot = row.querySelector('[data-slot="message"]:not([hidden])') || row.querySelector('[data-slot="event"]:not([hidden])');
    if (!slot) return false;
    // У высокой карточки за край может выйти только нижний отступ. Измеряем сам текст и эмоуты.
    const range = document.createRange();
    range.selectNodeContents(slot);
    const text = range.getBoundingClientRect(), card = row.getBoundingClientRect(), area = viewport.getBoundingClientRect();
    const top = Math.max(0, card.top, area.top + viewport.clientTop);
    const bottom = Math.min(innerHeight, card.bottom, area.top + viewport.clientTop + viewport.clientHeight);
    return text.top < top - 1 || text.bottom > bottom + 1;
  }

  function layout() {
    if (!template) return;
    if (!viewport.clientHeight) {
      if (frameCount) frameCount.textContent = "0";
      reportFit(Boolean(log.childElementCount));
      return;
    }
    const rows = [...log.children];
    for (const row of rows) row.hidden = false;
    // Новый первый видимый элемент должен вернуть себе шапку группы.
    let start = 0;
    do {
      document.dispatchEvent(new CustomEvent("chat:layout", { detail: { rows: rows.slice(start) } }));
      if (start === 0) updateFontFallbacks();
      if (log.offsetHeight <= viewport.clientHeight || start >= rows.length - 1) break;
      rows[start++].hidden = true;
    } while (start < rows.length);
    if (frameCount) frameCount.textContent = String(rows.length - start);
    reportFit(lastMessageClipped(log.lastElementChild));
  }

  function update(rows, opts, animate) {
    root.style.setProperty("--font-size", opts.fontPx + "px");
    if (viewport !== root) {
      if (frameTitle) frameTitle.textContent = opts.frameTitle ?? "";
      setFrameColor("--frame-accent", opts.frameAccent);
      setFrameColor("--frame-accent-2", opts.frameAccent2);
      root.dataset.ornaments = String(opts.ornaments !== false);
      for (const [key, value] of Object.entries(opts.themeOptions || {})) {
        root.setAttribute("data-option-" + key, String(value));
        if (typeof value === "number") root.style.setProperty("--option-" + key, String(value));
      }
    }
    root.dataset.clearCanvas = String(opts.clearCanvas);
    root.dataset.motion = String(opts.motion);
    root.dataset.time = String(opts.time);
    const active = new Set(rows.map(r => r.id));
    for (const [id, old] of nodes) {
      if (!active.has(id)) { old.row.remove(); nodes.delete(id); }
    }
    for (const [index, entry] of rows.entries()) {
      const signature = JSON.stringify([entry, opts.time, opts.badges, opts.motion]);
      const old = nodes.get(entry.id);
      if (old?.signature === signature) continue;
      const row = paint(entry, opts);
      if (old) old.row.replaceWith(row);
      else {
        if (animate && !lastRows.includes(entry.id)) row.classList.add("arriving");
        log.insertBefore(row, log.children[index] || null);
      }
      nodes.set(entry.id, { row, signature });
      document.dispatchEvent(new CustomEvent("chat:row", { detail: { row, entry } }));
    }
    // Порядок задаёт источник, в том числе при вставке запоздалой реплики.
    rows.forEach((entry, i) => {
      const row = nodes.get(entry.id).row;
      if (log.children[i] !== row) log.insertBefore(row, log.children[i] || null);
    });
    lastRows = rows.map(r => r.id);
    layout();
  }

  window.addEventListener("error", e => report("error", { text: e.message || "Ошибка JavaScript в пресете." }));
  window.addEventListener("unhandledrejection", e => report("error", { text: String(e.reason) }));
  function receive(data) {
    try {
      if (data.type === "init" && !template) {
        const policy = document.createElement("meta");
        policy.httpEquiv = "Content-Security-Policy";
        policy.content = "img-src data: " + data.imageOrigins.join(" ");
        document.head.append(policy);
        const theme = builtIn ? JSON.parse(builtIn.textContent) : data.theme;
        template = parseTemplate(theme.html);
        installFrame(theme.frame);
        assets = data.assets;
        const sheet = document.createElement("style");
        sheet.textContent = theme.css;
        document.head.append(sheet);
        if (theme.js.trim()) {
          const script = document.createElement("script");
          script.textContent = theme.js;
          document.body.append(script);
        }
        update(data.rows, data.options, false);
        restoreMissingHeart();
        document.fonts.ready.then(layout);
        applied();
      } else if (data.type === "show" && template) {
        update(data.rows, data.options, data.animate);
        if (data.check) applied();
      }
    } catch (error) { report("error", { text: error.message }); }
  }
  window.addEventListener("message", ({ source, origin, data, ports }) => {
    if (port || source !== parent || (builtIn && origin !== location.origin) ||
        data?.studio !== "chat-presets-v1" || data.type !== "connect" || !ports[0]) return;
    port = ports[0];
    port.onmessage = event => receive(event.data);
    report("connected");
  });
  function applied() {
    report("applied", failedFonts.size ? { failedFonts: [...failedFonts] } : {});
  }
  async function loadBundledFonts() {
    const tag = document.getElementById("chat-fonts");
    const faces = JSON.parse(tag.textContent);
    tag.remove();
    await Promise.all(faces.map(async ({ family, weight, style, data }) => {
      try {
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        const face = await new FontFace(family, bytes, { weight, style }).load();
        document.fonts.add(face);
        loadedFonts.add(family);
      } catch {
        failedFonts.add(family);
      }
    }));
  }
  loadBundledFonts().then(() => report("ready"));
})();
