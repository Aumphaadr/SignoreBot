import assert from "node:assert/strict";
import test from "node:test";
import "../src-tauri/overlay/fonts.js";
import "../src-tauri/overlay/roulette/art.js";
import "../src-tauri/overlay/roulette/sound.js";
import "../src-tauri/overlay/roulette/player.js";

const { layout, position, distance, motion, chance, percentage, timeline } = globalThis.SignoreRoulette;
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, `${x} ≠ ${y}`);

test("Переходы добавляют время только с выбранных сторон", () => {
  const r = { duration: 4, hold: 3, delay: 7 };
  assert.equal(timeline(r).endAt, 7000);
  const animation = { enter: "none", exit: "fadeOut", enterDuration: 0.7, exitDuration: 1.4 };
  assert.equal(timeline({ ...r, animation }).endAt, 8400);
  const expected = {
    "": "none", Left: "translateX(-100%)", Right: "translateX(100%)",
    Top: "translateY(-100%)", Bottom: "translateY(100%)", scale: "scale(0)",
  };
  for (const [side, transform] of Object.entries(expected)) {
    animation.enter = side === "scale" ? "scaleIn" : "fadeIn" + side;
    animation.exit = side === "scale" ? "scaleOut" : "fadeOut" + side;
    const t = timeline({ ...r, animation });
    assert.deepEqual(t.enter.hidden, { opacity: 0, transform });
    assert.deepEqual(t.exit.hidden, t.enter.hidden);
    assert.deepEqual([t.resultAt, t.exitAt, t.endAt], [4700, 7700, 9100]);
  }
  animation.exit = "none";
  assert.equal(timeline({ ...r, animation }).endAt, 7700);
});

test("Лента симметрична, центр стоит ровно, на краю заданный угол", () => {
  for (const width of [850, 1200]) {
    for (const tilt of [-35, -1, 0, 1, 35]) {
      const g = layout(tilt, width);
      const center = position(g, 0);
      close(center.x, 0);
      close(center.y, 0);
      close(center.degrees, 0);
      const left = position(g, -width / (2 * g.pitch));
      const right = position(g, width / (2 * g.pitch));
      close(right.x, width / 2);
      close(left.x, -right.x);
      close(left.y, right.y);
      close(left.degrees, -tilt);
      close(right.degrees, tilt);
      assert.ok(g.center + right.y - g.cellHeight / 2 > 0);
      assert.ok(g.center + right.y + g.cellHeight / 2 < g.height);
    }
  }
});

test("Движение в обоих направлениях приходит к выбранной ячейке независимо от частоты кадров", () => {
  for (const direction of ["left", "right"]) {
    for (const duration of [1, 6, 15]) {
      const r = { direction, duration };
      for (let winner = 0; winner < 6; ++winner) {
        const d = distance(r, winner, 6);
        close((winner - d) % 6, 0);
        assert.equal(Math.sign(d), direction === "left" ? 1 : -1);
        for (const fps of [30, 60]) {
          let previous = Math.abs(d);
          for (let frame = 0; frame <= duration * fps; frame++) {
            const shift = motion(r, (frame * 1000) / fps, d);
            assert.ok(Math.abs(shift) <= previous);
            previous = Math.abs(shift);
          }
          close(previous, 0);
          close(motion(r, duration * 1000 + 500, d), 0);
        }
      }
    }
  }
});

test("Проценты отражают активные веса и равные шансы, даже для редких исходов", () => {
  const cells = [6, 3, 1, 10000].map((weight, i) => ({ weight, enabled: i < 3 }));
  const r = { cells, equal: false };
  assert.deepEqual(
    cells.map((c) => chance(r, c)),
    [60, 30, 10, 0],
  );
  r.equal = true;
  cells[2].enabled = false;
  assert.deepEqual(
    cells.map((c) => chance(r, c)),
    [50, 50, 0, 0],
  );
  assert.equal(percentage(0.001), "< 0,01 %");
  assert.equal(percentage(99.999), "> 99,99 %");
});

function mockPlayers(t) {
  const players = [];
  globalThis.Audio = class {
    constructor(url) {
      this.url = url;
      players.push(this);
    }
    play() {
      this.playing = true;
      return Promise.resolve();
    }
    pause() {
      this.playing = false;
    }
    removeAttribute() {}
    load() {}
  };
  t.after(() => {
    delete globalThis.Audio;
  });
  return players;
}

test("Один файл на трёх дорожках воспроизводится независимо, остановка выключает все три", (t) => {
  const players = mockPlayers(t);
  const timer = t.mock.method(globalThis, "setTimeout", () => undefined);
  const audio = new globalThis.SignoreRouletteSound((name) => "/media/" + name);
  const track = (volume) => ({ effect: "media:tap.wav", volume });
  const r = { volume: 50, tick: track(20), finish: track(100), background: track(80) };
  audio.prepare(r);
  for (const name of ["background", "tick", "finish"]) audio.play(r, name);
  assert.deepEqual(
    players.map((a) => [a.loop, a.volume]),
    [
      [true, 0.4],
      [false, 0.1],
      [false, 0.5],
    ],
  );
  assert.ok(players.every((a) => a.playing && a.url === "/media/tap.wav"));
  assert.deepEqual(timer.mock.calls.map((call) => call.arguments[1]), [155, 3000]);
  timer.mock.calls[0].arguments[0]();
  assert.deepEqual(players.map((a) => a.playing), [true, false, true]);
  timer.mock.calls[1].arguments[0]();
  assert.deepEqual(players.map((a) => a.playing), [true, false, false]);
  audio.dispose();
  assert.ok(players.every((a) => !a.playing));
});

test("Прослушивание любой дорожки ждёт конца файла без зацикливания и лимитов прокрутки", (t) => {
  const players = mockPlayers(t);
  const timer = t.mock.method(globalThis, "setTimeout");
  const r = {
    volume: 50,
    background: { effect: "media:bed.wav", volume: 10 },
    tick: { effect: "media:tick.wav", volume: 40 },
    finish: { effect: "media:win.wav", volume: 90 },
  };
  for (const track of ["background", "tick", "finish"]) {
    const sound = new globalThis.SignoreRouletteSound((file) => file);
    const done = t.mock.fn();
    sound.audition(r, track, done);
    assert.equal(players.length, 1);
    const file = players.pop();
    assert.equal(file.url, r[track].effect.slice(6));
    assert.equal(file.playing, true);
    assert.equal(file.loop, false);
    assert.equal(file.volume, r[track].volume / 200);
    sound.setVolume({ ...r, volume: 100 }, track);
    assert.equal(file.volume, r[track].volume / 100);
    assert.equal(timer.mock.callCount(), 0);
    assert.equal(done.mock.callCount(), 0);
    file.onended();
    assert.deepEqual(done.mock.calls[0].arguments, [true]);
    sound.dispose();
    assert.equal(file.playing, false);
    assert.equal(file.onended, null);
    assert.equal(file.onerror, null);
  }
});

test("Ошибка чтения файла завершает прослушивание", (t) => {
  const players = mockPlayers(t);
  const sound = new globalThis.SignoreRouletteSound((file) => file);
  const done = t.mock.fn();
  sound.audition({ volume: 50, tick: { effect: "media:missing.wav", volume: 50 } }, "tick", done);
  players[0].onerror();
  assert.deepEqual(done.mock.calls[0].arguments, [false]);
  sound.dispose();
});

test("Встроенный щелчок звучит трижды при прослушивании и один раз на стыке", (t) => {
  const sound = new globalThis.SignoreRouletteSound();
  const r = { volume: 50, tick: { effect: "soft", volume: 40 }, finish: { effect: "glass", volume: 80 } };
  const ctx = {
    currentTime: 1,
    createGain: () => ({ gain: {}, connect() {}, disconnect: t.mock.fn() }),
    close: t.mock.fn(async () => {}),
  };
  sound.ctx = ctx;
  sound.unlock = () => {};
  const tones = [];
  sound.synthesize = (effect, track, level, monitor, when) => {
    const source = { effect, when, monitor };
    tones.push(source);
    return source;
  };
  const done = t.mock.fn(() => sound.stop());
  sound.audition(r, "tick", done);
  assert.deepEqual(tones.map((s) => s.effect), ["soft", "soft", "soft"]);
  assert.ok(tones[0].when > ctx.currentTime);
  assert.ok(tones[1].when > tones[0].when && tones[2].when > tones[1].when);
  assert.equal(tones[0].monitor.gain.value, 0.2);
  assert.equal(tones[0].onended, undefined);
  tones[2].onended();
  assert.equal(done.mock.callCount(), 1);
  assert.equal(ctx.close.mock.callCount(), 0);

  sound.audition(r, "tick", done);
  sound.stop();
  assert.equal(tones[3].monitor.disconnect.mock.callCount(), 1);
  sound.audition(r, "finish", done);
  tones[5].onended(); // Запоздалое событие прерванной серии.
  assert.equal(done.mock.callCount(), 1);
  assert.equal(tones.length, 7);
  tones[6].onended();
  assert.equal(done.mock.callCount(), 2);
  sound.play(r, "tick");
  assert.equal(tones.length, 8);
  assert.equal(tones[7].effect, "soft");
  sound.dispose();
  assert.equal(ctx.close.mock.callCount(), 1);
});

test("Отмена загрузки старого файла не останавливает новое прослушивание", async (t) => {
  const players = mockPlayers(t);
  const sound = new globalThis.SignoreRouletteSound((file) => file);
  const r = { volume: 50, tick: { effect: "media:tap.wav", volume: 50 } };
  const done = t.mock.fn();
  t.mock.method(globalThis.Audio.prototype, "play", () => Promise.reject(new Error("aborted")), { times: 1 });
  sound.audition(r, "tick", done);
  sound.stop();
  sound.audition(r, "tick", done);
  await Promise.resolve();
  assert.equal(done.mock.callCount(), 0);
  players[1].onended();
  assert.deepEqual(done.mock.calls[0].arguments, [true]);
  sound.dispose();
});
