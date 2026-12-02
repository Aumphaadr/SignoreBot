// Both the editor and OBS use the same document templates and presentation clock.
(() => {
  class ChatLayer {
    constructor(container, url, notify = () => {}, assets = {}) {
      Object.assign(this, { container, url, notify, assets });
      this.receive = event => {
        if (!this.frame || event.source !== this.frame.contentWindow || event.origin !== this.frameOrigin ||
            event.data?.studio !== "chat-presets-v1" || event.data.type !== "ready" || this.port) return;
        const channel = new MessageChannel();
        this.port = channel.port1;
        this.port.onmessage = ({ data }) => {
          if (this.port !== channel.port1) return;
          if (data.type === "connected") {
            this.connected = true;
            this.render(true);
          } else {
            if (data.type === "error") this.failed = true;
            this.notify(data);
          }
        };
        event.source.postMessage({ studio: "chat-presets-v1", type: "connect" }, "*", [channel.port2]);
      };
      window.addEventListener("message", this.receive);
    }
    reset() {
      clearTimeout(this.timer);
      this.port?.close();
      this.port = null;
      this.connected = false;
      this.failed = false;
      this.frame?.remove();
      this.frame = null;
    }
    destroy() {
      this.reset();
      window.removeEventListener("message", this.receive);
    }
    configure(layer, snapshot, restart = false) {
      const previous = this.layer;
      this.layer = layer;
      if (!layer) { this.reset(); return; }
      const sameCode = previous && ["html", "frame", "css", "js"].every(k => previous.style.code[k] === layer.style.code[k]);
      const keep = this.frame && !this.failed && !restart && sameCode && previous.builtin === layer.builtin
        && snapshot.generation === this.snapshot.generation && snapshot.moderation === this.snapshot.moderation;
      if (!keep) this.imageOrigins = new Set();
      this.options = { ...layer.style.settings, themeOptions: Object.fromEntries(
        layer.style.controls.map(({ key }) => [key, layer.style.settings[key]])) };
      delete this.options.mutedLogins;
      this.options.motion &&= !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const newOrigin = this.setSnapshot(snapshot);
      if (keep && !newOrigin) {
        this.frame.title = layer.style.name;
        this.render(false, true);
      } else this.mount();
    }
    mount() {
      this.reset();
      const f = document.createElement("iframe");
      const url = new URL(this.url, location.href);
      if (this.layer.builtin) {
        url.pathname = "/chat-preset/" + encodeURIComponent(this.layer.builtin);
        this.frameOrigin = url.origin;
      } else {
        f.setAttribute("sandbox", "allow-scripts");
        this.frameOrigin = "null";
        const css = this.layer.style.code.css.toLowerCase();
        const families = new Set(Array.from(document.fonts, face => face.family.replace(/["']/g, ""))
          .filter(family => css.includes(family.toLowerCase())));
        // Saved copies of the original presets can still refer only to system fonts.
        if (/georgia\s*,\s*(?:["']times new roman["']\s*,\s*)?serif\b/.test(css)) families.add("Noto Serif");
        if (css.includes("monospace")) families.add("Source Code Pro");
        if (css.includes("tahoma")) families.add("Roboto");
        if (families.size) url.searchParams.set("fonts", [...families].join(","));
      }
      f.referrerPolicy = "no-referrer";
      f.title = this.layer.style.name;
      f.style.cssText = "display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:normal";
      f.src = url.href;
      this.frame = f;
      this.container.replaceChildren(f);
    }
    setSnapshot(snapshot) {
      // Only image origins supplied by the chat source can be used inside authored styles.
      let newOrigin = false;
      const include = asset => {
        for (const url of [asset?.image, asset?.still]) {
          if (typeof url !== "string" || !url.startsWith("https://")) continue;
          try {
            const origin = new URL(url).origin;
            if (!this.imageOrigins.has(origin)) { this.imageOrigins.add(origin); newOrigin = true; }
          } catch { /* The fragment keeps its text fallback. */ }
        }
      };
      for (const row of snapshot.rows) {
        for (const badge of row.user.badges) include(badge.asset);
        for (const fragment of row.fragments) include(fragment.asset);
      }
      this.snapshot = snapshot;
      this.receivedAt = performance.now();
      return newOrigin;
    }
    update(snapshot) {
      if (!this.layer) return;
      const reset = this.snapshot.generation !== snapshot.generation || this.snapshot.moderation !== snapshot.moderation;
      const newOrigin = this.setSnapshot(snapshot);
      if (reset || newOrigin) this.mount(); else this.render(false);
    }
    render(init, check = false) {
      if (!this.connected) return;
      clearTimeout(this.timer);
      const opts = this.options;
      const now = this.snapshot.now + performance.now() - this.receivedAt;
      const delay = Math.min(3600, Math.max(0, opts.delay || 0)) * 1000;
      const ttl = Math.min(86400, Math.max(0, opts.ttl || 0)) * 1000;
      let next = Infinity;
      const visible = [];
      for (const row of this.snapshot.rows) {
        const start = row.timestamp + delay;
        const end = ttl ? (row.visibleUntil ?? start + ttl) : Infinity;
        if (start > now) next = Math.min(next, start);
        else if (end > now) { visible.push(row); next = Math.min(next, end); }
      }
      const rows = visible.slice(-Math.max(1, Math.min(100, opts.maxRows || 12)));
      this.port.postMessage(init ? { type: "init", imageOrigins: [...this.imageOrigins], theme: this.layer.style.code, assets: this.assets, options: opts, rows }
        : { type: "show", options: opts, rows, animate: opts.motion, check });
      if (Number.isFinite(next)) this.timer = setTimeout(() => this.render(false), Math.max(1, Math.ceil(next - now)));
    }
  }
  // Keep the latest live state while the finite OBS test is on screen.
  class ChatOutput {
    constructor(container, url) {
      this.container = container;
      this.chat = new ChatLayer(container, url);
    }
    display(layer, snapshot, assets = {}, restart = false) {
      this.container.hidden = !layer;
      if (layer) {
        this.container.style.width = layer.width + "px";
        this.container.style.height = layer.height + "px";
      }
      this.chat.assets = assets;
      this.chat.configure(layer, snapshot, restart);
    }
    configure(layer, snapshot) {
      clearTimeout(this.testTimer);
      const wasTesting = this.testing;
      this.testing = false;
      this.live = layer;
      this.snapshot = snapshot;
      this.updatedAt = performance.now();
      this.display(layer, snapshot, {}, wasTesting);
    }
    update(snapshot) {
      this.snapshot = snapshot;
      this.updatedAt = performance.now();
      if (!this.testing) this.chat.update(snapshot);
    }
    test(data) {
      clearTimeout(this.testTimer);
      if (!data.layer) {
        if (!this.testing) return;
        this.testing = false;
        this.display(this.live, this.snapshot && { ...this.snapshot, now: this.snapshot.now + performance.now() - this.updatedAt }, {}, true);
        return;
      }
      this.testing = true;
      this.display(data.layer, data.snapshot, data.assets, true);
      this.testTimer = setTimeout(() => this.test({ layer: null }), data.durationMs);
    }
  }
  globalThis.SignoreChatOutput = ChatOutput;
  globalThis.SignoreChatLayer = ChatLayer;
})();
