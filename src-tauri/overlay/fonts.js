// Один загрузчик для надписей, рулеток и их предпросмотра в приложении.
// Встроенные гарнитуры общие для всей страницы. У каждого показа свой
// набор файлов, чтобы одновременные алерты не сняли шрифты друг у друга.
globalThis.SignoreFonts = (() => {
  let bundled = [];
  // В OBS загрузка через @font-face может не сработать, а sans-serif — оказаться пустым.
  // Регистрируем файлы под отдельными именами до измерения текста и сигнала ready.
  const builtins = new Map();
  let nextFont = 0;
  async function fontFace(family, { data, url, weight, style }) {
    let bytes;
    if (data) bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    else {
      const response = await fetch(await url, { signal: AbortSignal.timeout(3500) });
      if (!response.ok) throw Error("Шрифт недоступен");
      bytes = await response.arrayBuffer();
    }
    return new FontFace(family, bytes, { weight: weight || "normal", style: style || "normal" }).load();
  }
  function register(cache, key, family, sources) {
    if (cache.has(key)) return cache.get(key).ready;
    const entry = { faces: [] };
    entry.ready = Promise.all(sources.map((source) => fontFace(family, source)))
      .then((faces) => {
        if (cache.get(key) === entry) {
          entry.faces = faces;
          for (const face of faces) document.fonts.add(face);
        }
        return JSON.stringify(family);
      })
      .catch((e) => {
        cache.delete(key);
        throw e;
      });
    cache.set(key, entry);
    return entry.ready;
  }
  // Импортированные файлы существуют только на время показа. Следующий запуск
  // увидит и удаление, и замену файла с тем же именем.
  function release(files) {
    for (const { faces } of files.values()) {
      for (const face of faces) document.fonts.delete(face);
    }
    files.clear();
  }
  async function loadFont(value, url, files) {
    if (value.startsWith("media:")) {
      const file = value.slice(6);
      if (!/\.(?:ttf|otf|woff2?)$/i.test(file)) throw Error("Неизвестный формат шрифта");
      if (files.has(file)) return files.get(file).ready;
      return register(files, file, "SB File " + ++nextFont, [{ url: url(file) }]);
    }
    const primary = value.trim().replace(/,\s*sans-serif$/i, "").trim();
    const family = primary.replace(/^["']|["']$/g, "");
    const faces = bundled.filter((f) => f.family.toLowerCase() === family.toLowerCase());
    if (faces.length) {
      const name = faces[0].family;
      return register(
        builtins,
        name,
        "SB " + name,
        faces.map((f) => ({ ...f, url: "/fonts/" + f.file })),
      );
    }
    // В редакторе встроенные шрифты подключены через CSS приложения.
    await document.fonts.load("600 22px " + primary, "Выпало");
    return primary;
  }

  return class {
    static configure(fonts) {
      bundled = fonts;
    }

    constructor(mediaUrl) {
      this.url = mediaUrl;
      this.files = new Map();
    }

    async resolve(values, strict = false) {
      const base = '"Jost", sans-serif';
      const [regular, ...fonts] = await Promise.all(
        [base, ...values].map((v) => loadFont(v || base, this.url, this.files).catch(() => null)),
      );
      if (strict && !regular) throw Error("Не удалось загрузить резервный шрифт");
      const fallback = (regular || '"Jost"') + ", sans-serif";
      const families = fonts.map((primary) => primary && primary !== regular ? primary + ", " + fallback : fallback);
      return { base: fallback, families, failed: fonts.includes(null) };
    }

    release() {
      release(this.files);
    }
  };
})();
