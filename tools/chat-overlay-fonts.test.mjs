// Fontconfig is deliberately empty only in this browser. Check actual characters,
// since CEF can return the right text and bounding boxes while painting nothing.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const chrome = process.env.CHROME || "/usr/bin/google-chrome";
const read = file => readFileSync(new URL("../src-tauri/" + file, import.meta.url), "utf8");

function documentHtml(damagedFamily) {
  const fonts = JSON.parse(read("fonts/manifest.json"))
    .filter(font => ["Jost", "Noto Serif", "Source Code Pro", "Handjet"].includes(font.family))
    .flatMap(({ family, faces }) => faces.map(({ weight, style, file }) => ({
      family, weight, style, data: family === damagedFamily ? "AAECAw=="
        : readFileSync(new URL("../src-tauri/fonts/" + file, import.meta.url), "base64")
    })));
  return read("overlay/chat/frame.html").replace("/*__FONTS__*/", "")
    .replace("/*__FONT_DATA__*/", JSON.stringify(fonts))
    .replace("/*__BASE__*/", read("overlay/chat/frame.css"))
    .replace("/*__FRAME__*/", read("overlay/chat/frame.js"));
}

// The pipe keeps the browser local, with a temporary profile and no listening port.
async function openPage(t) {
  const dir = mkdtempSync(join(tmpdir(), "signorebot-fonts-"));
  const config = join(dir, "fonts.conf");
  writeFileSync(config, "<fontconfig><cachedir>" + dir + "</cachedir></fontconfig>");
  const browser = spawn(chrome, ["--headless", "--no-first-run", "--disable-background-networking", "--log-level=3",
    "--user-data-dir=" + dir, "--remote-debugging-pipe", "about:blank"], {
    stdio: ["ignore", "ignore", "inherit", "pipe", "pipe"], env: { ...process.env, FONTCONFIG_FILE: config }
  });
  const closed = once(browser, "exit");
  t.after(async () => {
    if (browser.exitCode === null) browser.stdio[3].end('{"method":"Browser.close","id":0}\0');
    await closed;
    browser.stdio[4].destroy();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const output = browser.stdio[4].setEncoding("utf8")[Symbol.asyncIterator]();
  let buffer = "", id = 0, sessionId;
  async function send(method, params = {}) {
    browser.stdio[3].write(JSON.stringify({ id: ++id, method, params, sessionId }) + "\0");
    for (;;) {
      while (!buffer.includes("\0")) {
        const { done, value } = await output.next();
        if (done) throw Error("Chrome closed during " + method);
        buffer += value;
      }
      const end = buffer.indexOf("\0");
      const reply = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (reply.id !== id) continue;
      if (reply.error) throw Error(reply.error.message);
      return reply.result;
    }
  }
  const { targetInfos } = await send("Target.getTargets");
  const { targetId } = targetInfos.find(target => target.type === "page");
  ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
  return {
    async evaluate(expression) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    },
    async screenshot() { return (await send("Page.captureScreenshot")).data; }
  };
}

function mount(html, options, theme) {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.style = "width:640px;height:340px;border:0";
    const channel = new MessageChannel();
    window.onmessage = ({ data }) => {
      if (data.type === "ready") iframe.contentWindow.postMessage({ studio: "chat-presets-v1", type: "connect" }, "*", [channel.port2]);
    };
    channel.port1.onmessage = ({ data }) => {
      if (data.type === "error") reject(Error(data.text));
      if (data.type === "applied") resolve(data.failedFonts || []);
      if (data.type !== "connected") return;
      channel.port1.postMessage({ type: "init", imageOrigins: [], assets: {}, options, rows: [{
        id: "1", timestamp: 1733173320000, kind: "message", user: { login: "fox", name: "Лиса", badges: [] },
        fragments: [{ type: "text", text: "Листья шумят. Привет, чат!" }]
      }], theme: theme ?? {
        frame: '<header data-slot="title"></header><div data-slot="log"></div>',
        html: '<div class="line"><b data-slot="name"></b><span data-slot="message"></span><time data-slot="time"></time></div>',
        css: '#chat { background: #24252c; --reader-font: Georgia, serif; }' +
          '.line { display: grid; font-family: var(--reader-font); }' +
          '[data-slot=title] { font-family: system-ui; }' +
          '[data-slot=name] { font: bold var(--font-size)/1.4 var(--reader-font) !important; }' +
          '[data-slot=time] { font-family: "Missing Family"; }' +
          '@media (max-width: 500px) { #chat { --reader-font: monospace; } }',
        js: ""
      }});
    };
    iframe.srcdoc = html;
    document.body.replaceChildren(iframe);
    window.slot = name => iframe.contentDocument.querySelector('[data-slot=' + name + ']');
  });
}

test("chat paints Cyrillic without system fonts, including inherited variables and font shorthand", {
  skip: process.platform !== "linux" || !existsSync(chrome) ? "Requires Linux and Chrome (set CHROME)" : false,
  timeout: 20000
}, async t => {
  const page = await openPage(t);
  const options = { ...JSON.parse(read("overlay/chat/catalog.json")).defaults, time: true, motion: false };
  const render = damaged => page.evaluate('(' + mount + ')(' + JSON.stringify(documentHtml(damaged)) + ',' + JSON.stringify(options) + ')');
  assert.deepEqual(await render(), []);
  const visible = await page.screenshot();
  for (const name of ["message", "name", "title", "time"]) {
    await page.evaluate('slot("' + name + '").style.webkitTextFillColor = "transparent"');
    assert.ok(visible !== await page.screenshot(), name + " painted no text");
    await page.evaluate('slot("' + name + '").style.webkitTextFillColor = ""');
  }
  const stack = () => page.evaluate('getComputedStyle(slot("message")).fontFamily');
  assert.match(await stack(), /^Georgia, serif, "Noto Serif"/);
  await page.evaluate('document.querySelector("iframe").style.width = "440px"');
  await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
  assert.match(await stack(), /^monospace, "Source Code Pro"/);
  assert.deepEqual(await render("Noto Serif"), ["Noto Serif"]);
  assert.match(await stack(), /^Georgia, serif, ["']?Jost/);
});

test("the default Last Save title fits next to its crystal", {
  skip: process.platform !== "linux" || !existsSync(chrome) ? "Requires Linux and Chrome (set CHROME)" : false,
  timeout: 20000
}, async t => {
  const page = await openPage(t);
  const { defaults, presets } = JSON.parse(read("overlay/chat/catalog.json"));
  const options = { ...defaults, ...presets.find(p => p.id === "last-save").settings, motion: false };
  const file = name => read("overlay/chat/presets/last-save/" + name);
  const theme = { frame: file("frame.html"), html: file("row.html"), css: file("style.css"), js: "" };
  const args = [documentHtml(), options, theme].map(value => JSON.stringify(value)).join(",");
  assert.deepEqual(await page.evaluate('(' + mount + ')(' + args + ')'), []);
  const title = await page.evaluate('slot("title").textContent');
  assert.equal(title, options.frameTitle);
  const [width, content] = await page.evaluate('[slot("title").clientWidth, slot("title").scrollWidth]');
  assert.ok(width > 0 && width >= content, title + ": " + content + "px in " + width + "px");
});

async function openRoulette(t) {
  const page = await openPage(t);
  const font = file => readFileSync(new URL("../src-tauri/fonts/" + file, import.meta.url), "base64");
  const fonts = [{ family: "Jost", weight: "100 900", file: "Jost.ttf", data: font("Jost.ttf") }];
  const css = JSON.stringify(read("overlay/roulette/style.css"));
  await page.evaluate(read("overlay/fonts.js") + "\nvoid 0");
  for (const file of ["art", "sound", "player"]) {
    await page.evaluate(read("overlay/roulette/" + file + ".js") + "\nvoid 0");
  }
  await page.evaluate(`
    SignoreFonts.configure(${JSON.stringify(fonts)});
    SignoreRoulette.configure(${css}, {});
    const host = document.createElement('div');
    host.style = 'width:640px;height:340px';
    document.body.replaceChildren(host);
    let player;
    const sample = 'data:font/woff2;base64,${font("SourceCodePro-Regular.woff2")}';
    async function render(skin, cellFont, resultFont, showLabel = true) {
      player?.dispose();
      player = new SignoreRoulette.Player(host, file => file === "mine.woff2" ? sample : "data:font/ttf;base64,AAECAw==", true);
      await player.prepare({
        skin, tilt: 0, pin: 'notch', showOdds: true, equal: true, cellFont, resultFont,
        cells: ['Чайная пауза', 'Покажи котика'].map((text, id) => ({id: String(id), text, enabled: true, art: 'cat'}))
      }, false, true, showLabel);
      return [getComputedStyle(slot(".caption")).fontFamily, getComputedStyle(slot("#verdict")).fontFamily, player.fontFailed];
    }
    const slot = selector => selector === "#verdict" ? player.label : player.tiles[0].querySelector(selector);
  `);
  return page;
}

test("roulette paints captions, odds and result in OBS without system fonts", {
  skip: process.platform !== "linux" || !existsSync(chrome) ? "Requires Linux and Chrome (set CHROME)" : false,
  timeout: 25000
}, async t => {
  const page = await openRoulette(t);
  const checkText = async () => {
    const visible = await page.screenshot();
    for (const name of [".caption", ".odds", "#verdict"]) {
      await page.evaluate('slot("' + name + '").style.webkitTextFillColor = "transparent"');
      assert.ok(visible !== await page.screenshot(), name + " painted no text");
      await page.evaluate('slot("' + name + '").style.webkitTextFillColor = ""');
    }
  };
  for (const skin of ["bloom", "gala", "clean", "circuit"]) {
    await page.evaluate(`render("${skin}", '"Jost", sans-serif', '"Jost", sans-serif')`);
    await checkText();
  }
  const [cell, result, failed] = await page.evaluate(`render("bloom", "media:mine.woff2", '"No Such Font", sans-serif')`);
  assert.match(cell, /^"SB File .*"SB Jost"/);
  assert.match(result, /^"No Such Font", "SB Jost"/);
  assert.equal(failed, false);
  await checkText();
  const damaged = await page.evaluate('render("clean", "media:bad.ttf", "media:bad.ttf")');
  assert.deepEqual(damaged, ['"SB Jost", sans-serif', '"SB Jost", sans-serif', true]);
  assert.equal(await page.evaluate("document.fonts.size"), 1);
  await checkText();
});

test("roulette resumes transitions, delays audio and finishes only after the exit", {
  skip: process.platform !== "linux" || !existsSync(chrome) ? "Requires Linux and Chrome (set CHROME)" : false,
  timeout: 20000,
}, async t => {
  const page = await openRoulette(t);
  await page.evaluate(`
    const events = [];
    async function startAt(elapsed) {
      await render("clean", "Jost", "Jost", false);
      Object.assign(player.r, {
        duration: 1, hold: 1, direction: "left",
        animation: { enter: "fadeInTop", exit: "fadeOutRight", enterDuration: 2, exitDuration: 2 }
      });
      const start = performance.now() - elapsed;
      const mark = name => events.push([name, performance.now() - start]);
      player.sound.play = (_, name) => mark(name);
      player.play("1", elapsed, true, "test", mark);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const style = getComputedStyle(player.layer);
      const matrix = new DOMMatrixReadOnly(style.transform);
      return [matrix.m41, matrix.m42, Number(style.opacity), player.label.textContent];
    }
  `);
  const entering = await page.evaluate("startAt(900)");
  assert.equal(entering[0], 0);
  assert.ok(entering[1] < 0 && entering[1] > -340);
  assert.ok(entering[2] > 0 && entering[2] < 1);
  assert.equal(entering[3], "");
  assert.deepEqual(await page.evaluate("events"), []);
  // Starting another spin disposes the first. Its delayed audio and callbacks must stay silent.
  const spinning = await page.evaluate("startAt(2200)");
  assert.deepEqual(spinning, [0, 0, 1, ""]);
  const leaving = await page.evaluate("startAt(4900)");
  assert.ok(leaving[0] > 0 && leaving[0] < 640);
  assert.equal(leaving[1], 0);
  assert.ok(leaving[2] > 0 && leaving[2] < 1);
  assert.equal(leaving[3], "Выпало: Покажи котика");
  assert.deepEqual(await page.evaluate('events.filter(([e]) => e !== "tick").map(([e]) => e)'), ["background", "shown"]);
  const finished = await page.evaluate(`
    new Promise(resolve => {
      const wait = () => events.some(([name]) => name === "finished") ? resolve(events) : setTimeout(wait, 20);
      wait();
    })
  `);
  assert.deepEqual(finished.filter(([e]) => e !== "tick").map(([e]) => e), ["background", "shown", "finished"]);
  assert.ok(finished.at(-1)[1] >= 5990);
  assert.equal(await page.evaluate('player.dispose(); host.shadowRoot.querySelector("#presentation")'), null);
});

test("media text loads its own font before playback and releases it on clear", {
  skip: process.platform !== "linux" || !existsSync(chrome) ? "Requires Linux and Chrome (set CHROME)" : false,
  timeout: 20000,
}, async t => {
  const page = await openPage(t);
  const bytes = file => readFileSync(new URL("../src-tauri/fonts/" + file, import.meta.url), "base64");
  const fonts = [{ family: "Jost", weight: "100 900", data: bytes("Jost.ttf") }];
  const html = read("overlay/overlay.html")
    .replace("/*__FONT_LOADER__*/", () => read("overlay/fonts.js"))
    .replace("/*__OVERLAY_FONTS__*/", JSON.stringify(fonts))
    .replace("/*__SHARED_CSS__*/", () => read("overlay/overlay.css"));
  // Run the real queue and immediate-layer code without the socket or persistent browser storage.
  const [body, script] = html.split("<script>");
  await page.evaluate(`
    document.documentElement.innerHTML = ${JSON.stringify(body)};
    const localStorage = {getItem: () => null};
    const sample = 'data:font/woff2;base64,${bytes("SourceCodePro-Regular.woff2")}';
    const loadSample = () => window.fetch(sample);
    const fetch = url => url === "/media/mine.woff2?key=" ? loadSample()
      : url === "/media/late.woff2?key=" ? new Promise(done => window.resumeFont = () => done(loadSample()))
      : Promise.resolve(new Response("", {status: 404}));
    ${script.slice(0, script.indexOf("async function init()"))}
    const alertText = fontFamily => ({
      type: "text", duration: 30, text: { enabled: true, content: "Проверка 123", font: { fontFamily, color: "#452582" } }
    });
    const output = () => [...document.querySelectorAll(".text-element")].map(el => getComputedStyle(el).fontFamily);
    const files = () => [...document.fonts].filter(f => f.family.startsWith("SB File")).length;
    mediaQueue.push(alertText("media:mine.woff2"));
    playNext().then(output);
  `).then(families => assert.match(families[0], /^"SB File .*"SB Jost"/));
  const visible = await page.screenshot();
  await page.evaluate('document.querySelector(".text-element").style.webkitTextFillColor = "transparent"');
  assert.ok(visible !== await page.screenshot(), "queue painted no text");
  await page.evaluate('playImmediate(alertText("media:mine.woff2"))');
  assert.equal(await page.evaluate("files()"), 2);
  assert.notEqual(await page.evaluate("output()[0]"), await page.evaluate("output()[1]"));
  assert.equal(await page.evaluate("clearQueue(); files()"), 1);
  assert.match(await page.evaluate("output()[0]"), /^"SB File /);
  assert.equal(await page.evaluate("clearAll(); files()"), 0);
  // The pending pause of the old queue must not clear a newly started overlay.
  assert.deepEqual(await page.evaluate(`
    (async () => {
      const later = window.setTimeout;
      let next;
      window.setTimeout = (fn, ms) => ms === MEDIA_PAUSE_DELAY ? (next = fn) : later(fn, ms);
      mediaQueue.push(alertText("media:mine.woff2"));
      await playNext();
      finishQueuedMedia("none", 0, queuedPlaybackGeneration);
      window.setTimeout = later;
      clearQueue();
      mediaQueue.push(alertText("media:mine.woff2"));
      await playNext();
      next();
      const result = [output().length, files()];
      clearQueue();
      return result;
    })()
  `), [1, 1]);
  assert.deepEqual(await page.evaluate('playImmediate(alertText("media:missing.ttf")).then(output)'), ['"SB Jost", sans-serif']);
  assert.deepEqual(await page.evaluate(`
    clearAll();
    const pending = playImmediate(alertText("media:late.woff2"));
    clearAll();
    Promise.resolve().then(() => window.resumeFont()).then(() => pending).then(() => [output(), files()]);
  `), [[], 0]);
});
