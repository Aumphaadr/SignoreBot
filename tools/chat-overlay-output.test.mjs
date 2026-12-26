import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src-tauri/overlay/chat/host.js", import.meta.url), "utf8");
test("every built-in chat style ships a gallery picture", () => {
  const catalog = JSON.parse(readFileSync(new URL("../src-tauri/overlay/chat/catalog.json", import.meta.url)));
  for (const { id } of catalog.presets) {
    const picture = readFileSync(new URL("../src/components/ChatOverlay/thumbnails/" + id + ".webp", import.meta.url));
    assert.equal(picture.toString("ascii", 8, 12), "WEBP", id);
  }
});

test("planetarium only animates new mentions of the streamer with effects enabled", () => {
  const script = readFileSync(new URL("../src-tauri/overlay/chat/presets/planetarium/script.js", import.meta.url), "utf8");
  const dataset = { ornaments: "true", motion: "true", optionMeteor: "true" };
  let onRow, flashes = 0;
  runInNewContext(script, { document: {
    getElementById: () => ({ dataset, querySelector: () => ({ animate() { flashes++; } }) }),
    addEventListener(type, handler) { if (type === "chat:row") onRow = handler; }
  } });
  const show = (toHost, arriving) => onRow({ detail: {
    entry: { toHost }, row: { classList: { contains: cls => arriving && cls === "arriving" } }
  } });
  show(true, false);
  show(false, true);
  for (const key of Object.keys(dataset)) {
    dataset[key] = "false";
    show(true, true);
    dataset[key] = "true";
  }
  assert.equal(flashes, 0);
  show(true, true);
  assert.equal(flashes, 1);
});

const layer = (id, builtin = id) => ({ builtin, width: 480, height: 600, style: {
  id, name: id, code: { html: id, frame: "", css: "font-family: Comfortaa", js: "" }, controls: [], settings: {}
} });
const rows = (id, now = 1000) => ({ generation: 1, moderation: 0, now, rows: [
  { id, timestamp: now, user: { badges: [] }, fragments: [] }
] });

test("the frame registers bundled fonts from bytes before it accepts chat", async () => {
  const frame = readFileSync(new URL("../src-tauri/overlay/chat/frame.js", import.meta.url), "utf8");
  const reports = [], registered = [];
  let finishLoad;
  const font = { family: "Comfortaa", weight: "300 700", style: "normal", data: "AAECAw==" };
  class FontFace {
    constructor(family, bytes, descriptors) {
      assert.equal(family, font.family);
      assert.deepEqual([...bytes], [0, 1, 2, 3]);
      assert.equal(descriptors.weight, font.weight);
    }
    load() { return new Promise(resolve => { finishLoad = () => resolve(this); }); }
  }
  runInNewContext(frame, {
    document: {
      querySelector: () => ({}), fonts: { add: face => registered.push(face) },
      getElementById: id => id === "chat-fonts" ? { textContent: JSON.stringify([font]), remove() {} } : null,
    },
    window: { addEventListener() {} }, parent: { postMessage: m => reports.push(m.type) }, FontFace, atob,
  });
  assert.deepEqual(reports, []);
  finishLoad();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(registered.length, 1);
  assert.deepEqual(reports, ["ready"]);
});

function sourcePage() {
  let time = 0, listener;
  const timers = new Map(), posts = [];
  const surface = { style: {}, replaceChildren(frame) { this.frame = frame; } };
  class Channel {
    port1 = { postMessage(data) { posts.push(data); }, close() {} };
    port2 = { connected: () => this.port1.onmessage({ data: { type: "connected" } }) };
  }
  const env = {
    URL, MessageChannel: Channel, location: { href: "http://localhost/overlay/live?key=private" },
    document: {
      fonts: [{ family: "Comfortaa" }], createElement: () => ({
        style: {}, attrs: {}, setAttribute(k,v) { this.attrs[k] = v; },
        contentWindow: { postMessage(_msg, _origin, [port]) { port.connected(); } },
        remove() { if (surface.frame === this) delete surface.frame; }
      })
    },
    window: { addEventListener(_name, fn) { listener = fn; }, matchMedia: () => ({ matches: false }) },
    performance: { now: () => time },
    setTimeout(fn, ms) { timers.set(fn, time + ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  };
  runInNewContext(source, env);
  return {
    output: new env.SignoreChatOutput(surface, "/chat-frame"), surface, posts,
    ready(frame = surface.frame, origin = "http://localhost") {
      listener({ source: frame.contentWindow, origin, data: { studio: "chat-presets-v1", type: "ready" } });
    },
    advance(ms) { time += ms; for (const [fn, end] of timers) if (end <= time) { timers.delete(fn); fn(); } }
  };
}

test("resizing preserves the document, old frames cannot replace the selected preset", () => {
  const { output, surface, ready, posts } = sourcePage();
  const a = layer("strawberry");
  output.configure(a, rows("first"));
  const initial = surface.frame;
  assert.equal(initial.src, "http://localhost/chat-preset/strawberry");
  ready();
  output.configure({ ...a, height: 800 }, rows("second"));
  assert.equal(surface.frame, initial);
  assert.equal(surface.style.height, "800px");
  assert.equal(posts.at(-1).rows[0].id, "second");
  output.configure(layer("user_copy", null), rows("copy"));
  assert.equal(surface.frame.attrs.sandbox, "allow-scripts");
  assert.equal(surface.frame.src, "http://localhost/chat-frame?fonts=Comfortaa");
  ready(initial);
  ready();
  assert.equal(posts.at(-1).rows[0].id, "second");
  ready(surface.frame, "null");
  assert.equal(posts.at(-1).rows[0].id, "copy");
});

test("saved copies of system-font presets ask the isolated frame for portable faces", () => {
  const { output, surface } = sourcePage();
  for (const [stack, family] of [
    ['Georgia, "Times New Roman", serif', "Noto Serif"], ["Georgia, serif", "Noto Serif"],
    ["Tahoma, Arial, sans-serif", "Roboto"], ["ui-monospace, monospace", "Source Code Pro"],
    ["monospace", "Source Code Pro"],
  ]) {
    const custom = layer("user_copy", null);
    custom.style.code.css = `.author { font: bold 16px/1.2 ${stack}; }`;
    output.configure(custom, rows("example"));
    assert.equal(new URL(surface.frame.src).searchParams.get("fonts"), family);
    assert.equal(surface.frame.attrs.sandbox, "allow-scripts");
  }
});

test("an OBS test restores current moderated chat, respects TTL and clears on disconnect", () => {
  const { output, ready, advance, posts, surface } = sourcePage();
  const live = layer("glow");
  live.style.settings.ttl = 4;
  const demo = { layer: layer("neon"), snapshot: rows("demo"), assets: {}, durationMs: 12000 };
  output.configure(live, rows("old"));
  ready();
  output.test(demo);
  ready();
  advance(11000);
  output.update({ ...rows("arrived during test", 12000), moderation: 2 });
  assert.equal(posts.at(-1).rows[0].id, "demo");
  advance(1000);
  ready();
  assert.equal(posts.at(-1).rows[0].id, "arrived during test");
  output.test(demo);
  advance(12000);
  ready();
  assert.equal(posts.at(-1).rows.length, 0);
  output.configure(null);
  output.test(demo);
  ready();
  output.test({ layer: null });
  assert.equal(surface.hidden, true);
  assert.equal(surface.frame, undefined);
  output.test(demo);
  output.configure(null);
  advance(12000);
  assert.equal(surface.frame, undefined);
});

test("a preset switch shows old rows until their shared deadline, even without new chat", () => {
  const { output, ready, advance, posts } = sourcePage();
  for (const [id, seconds] of [["captions", 14], ["lower-third", 12]]) {
    const preset = layer(id);
    preset.style.settings.ttl = seconds;
    const snap = rows("old", 100_000);
    snap.rows[0].timestamp = 5000;
    snap.rows[0].visibleUntil = snap.now + seconds * 1000;
    output.configure(preset, snap);
    ready();
    assert.equal(posts.at(-1).rows[0].timestamp, 5000);
    advance(3000);
    output.configure({ ...preset, width: 800 }, { ...snap, now: snap.now + 3000 });
    advance(seconds * 1000 - 3001);
    assert.equal(posts.at(-1).rows[0].id, "old");
    advance(1);
    assert.equal(posts.at(-1).rows.length, 0);
  }
});
