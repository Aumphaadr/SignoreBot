// Синтез коротких эффектов. Выбранные в «Медиа» файлы играют по локальным URL.
globalThis.SignoreRouletteSound = class {
  constructor(url) {
    this.url = url;
    this.players = new Map();
    this.lastTick = -Infinity;
  }

  prepare(r, tracks = ["background", "tick", "finish"]) {
    // Один файл можно поставить и на фон, и на щелчок. Независимые
    // проигрыватели не сбивают друг другу позицию, громкость и зацикливание.
    for (const track of tracks) {
      const { effect } = r[track];
      if (effect.startsWith("media:") && !this.players.has(track)) {
        const a = new Audio(this.url(effect.slice(6)));
        a.preload = "auto";
        this.players.set(track, a);
      }
    }
  }

  unlock() {
    if (!window.AudioContext) return;
    this.ctx ??= new AudioContext();
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
  }

  // В редакторе выбранный файл всегда звучит один раз целиком.
  audition(r, track, done) {
    this.prepare(r, [track]);
    const audio = this.players.get(track);
    if (audio) {
      audio.loop = false;
      const finish = (ok) => {
        if (this.players.get(track) === audio) done(ok);
      };
      audio.onended = () => finish(true);
      audio.onerror = () => finish(false);
      this.setVolume(r, track);
      audio.play().catch(() => finish(false));
      return;
    }
    this.unlock();
    if (!this.ctx) return done(false);
    const monitor = this.ctx.createGain();
    this.monitor = monitor;
    monitor.connect(this.ctx.destination);
    this.setVolume(r, track);
    // Даём аудиовыходу запуститься. Три удара помогают расслышать тембр
    // короткого щелчка. Интервалы отсчитывает сам Web Audio.
    const first = this.ctx.currentTime + 0.08;
    const count = track === "tick" ? 3 : 1;
    let source;
    for (let i = 0; i < count; ++i) {
      source = this.synthesize(r[track].effect, track, 1, monitor, first + i * 0.32);
      if (!source) return done(false);
    }
    source.onended = () => {
      if (this.monitor === monitor) done(true);
    };
  }

  setVolume(r, track) {
    const level = (r[track].volume * r.volume) / 10000;
    const audio = this.players.get(track);
    if (audio) audio.volume = level;
    if (this.monitor) this.monitor.gain.value = level;
  }

  play(r, track) {
    const { effect, volume } = r[track];
    const level = (volume * r.volume) / 10000;
    if (effect === "off" || !level || r.muted) return;
    const loop = track === "background",
      tick = track === "tick";
    if (tick) {
      if (performance.now() - this.lastTick < 60) return;
      this.lastTick = performance.now();
    }
    const audio = this.players.get(track);
    if (audio) {
      clearTimeout(audio.timer);
      clearInterval(audio.fade);
      audio.loop = loop;
      audio.volume = level;
      audio.currentTime = 0;
      audio.play().catch(() => {});
      if (loop) this.bed = audio;
      else audio.timer = setTimeout(() => audio.pause(), tick ? 155 : 3000);
      return;
    }
    this.unlock();
    if (this.ctx) this.synthesize(effect, track, level);
  }

  synthesize(effect, track, level, monitor, now = this.ctx.currentTime) {
    const ac = this.ctx;
    const loop = track === "background",
      tick = track === "tick";
    const g = ac.createGain();
    g.connect(monitor || ac.destination);
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(level * 0.6, now + (loop ? 0.08 : 0.002));
    if (loop) {
      const buffer = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; ++i) {
        const pulse = effect === "wheel" ? 0.28 + 0.7 * Math.sin((i / ac.sampleRate) * 9 * Math.PI) ** 10 : 0.75;
        data[i] = (Math.random() * 2 - 1) * pulse;
      }
      const source = ac.createBufferSource(),
        filter = ac.createBiquadFilter();
      source.buffer = buffer;
      source.loop = !monitor;
      filter.type = "bandpass";
      filter.frequency.value = effect === "air" ? 800 : 390;
      source.connect(filter);
      filter.connect(g);
      source.start(now);
      if (!monitor) this.bed = { source, g };
      return source;
    }
    const tones = {
      soft: [1050, 250, 0.105, "sine"],
      button: [720, 170, 0.12, "triangle"],
      wood: [445, 190, 0.135, "sine"],
      bubble: [285, 970, 0.19, "sine"],
      signal: [330, 130, 0.26, "triangle"],
      glass: [1550, 1480, 0.41, "sine"],
    };
    if (!Object.hasOwn(tones, effect)) return;
    const [a, b, length, wave] = tones[effect];
    const source = ac.createOscillator();
    source.type = wave;
    source.frequency.setValueAtTime(a, now);
    source.frequency.exponentialRampToValueAtTime(b, now + length * (tick ? 0.32 : 0.7));
    // К следующему стыку (не раньше 60 мс) остаётся только тихий хвост.
    if (tick) g.gain.exponentialRampToValueAtTime(level * 0.06, now + length * 0.4);
    g.gain.exponentialRampToValueAtTime(level * 0.0001, now + length);
    source.connect(g);
    source.start(now);
    source.stop(now + length + 0.01);
    return source;
  }

  fade() {
    const bed = this.bed;
    if (!bed) return;
    this.bed = null;
    if (bed.source) {
      const t = this.ctx.currentTime;
      bed.g.gain.setTargetAtTime(0, t, 0.035);
      bed.source.stop(t + 0.18);
    } else {
      bed.fade = setInterval(() => {
        bed.volume *= 0.65;
        if (bed.volume < 0.01) {
          clearInterval(bed.fade);
          bed.pause();
        }
      }, 18);
    }
  }

  stop() {
    for (const a of this.players.values()) {
      a.onended = a.onerror = null;
      clearInterval(a.fade);
      clearTimeout(a.timer);
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    this.players.clear();
    this.bed = null;
    this.monitor?.disconnect();
    this.monitor = null;
  }

  dispose() {
    this.stop();
    // В WebKit событие ended приходит до вывода последних сэмплов.
    // В редакторе закрываем контекст только при уходе с панели.
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
};
