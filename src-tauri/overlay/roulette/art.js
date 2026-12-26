// Векторные стикеры и декор. Одни и те же картинки у редактора и источника OBS.
globalThis.SignoreRouletteArt = (() => {
  const svg = (content) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-hidden="true">${content}</svg>`;
  const stickers = {
    cat: [
      "Котёнок",
      `<path fill="#fffdf8" d="M17 42Q9 23 16 11Q29 9 42 23Q52 21 62 24Q80 8 86 13Q90 25 84 44C99 79 75 84 51 84S3 77 17 42Z"/>
 <path fill="#ffcbbb" stroke="none" d="M19 36L19 17L35 25ZM67 26L81 18L81 37Z"/>
 <path fill="#ffb179" stroke="none" d="M36 28Q46 21 63 26Q74 37 61 39L52 33L44 40Z"/>
 <path fill="none" d="M26 50q5-9 10 0M63 50q5-9 10 0M42 54q4 6 8 1q4 5 8-1"/>
 <path stroke-width="2.5" d="M22 51L9 47M21 57L7 60M79 51L92 47M80 57L95 59M48 51h4l-2 2Z"/>
 <path stroke="none" fill="#ffadbc" d="M23 56a7 4 0 1 0 14 0a7 4 0 1 0-14 0M62 56a7 4 0 1 0 14 0a7 4 0 1 0-14 0"/>
 <path fill="#ff6292" d="M50 71C61 52 83 70 50 91C17 70 39 52 50 71Z"/>
 <path fill="#fffdf8" d="M37 69c13 11-2 21-12 11s3-19 12-11m26 0c-13 11 2 21 12 11s-3-19-12-11"/>`,
    ],
    cup: [
      "Чашка",
      `<path stroke="#ad617e" fill="none" d="M37 11q-5 5 0 10t0 10M52 6q-5 5 0 10t0 10M66 14q-4 5 0 11"/>
 <ellipse cx="50" cy="82" rx="39" ry="7" fill="#ffaba8"/><path fill="#fffaf4" fill-rule="evenodd" d="M67 42Q95 31 94 52T64 70ZM70 50Q89 41 85 54Q84 61 69 62Z"/>
 <path fill="#fffdf4" d="M13 40H78Q78 82 48 82Q17 82 13 40Z"/><ellipse cx="45" cy="40" rx="32" ry="8" fill="#ffe1c1"/><ellipse cx="45" cy="42" rx="25" ry="4" fill="#af6044" stroke="none"/>
 <path fill="#ff6d8d" stroke="none" d="M46 59C56 45 67 60 46 72C25 60 36 45 46 59Z"/>`,
    ],
    pad: [
      "Геймпад",
      `<g transform="rotate(-10 50 50)"><path d="M14 37Q21 18 42 30H58Q79 18 86 37L94 72Q92 91 73 79L62 66H38L26 79Q6 91 6 72Z" fill="#be9bfe"/>
 <path d="M14 32Q21 13 42 25H58Q79 13 86 32L94 67Q92 86 73 74L62 61H38L26 74Q6 86 6 67Z" fill="#faf7ff"/>
 <path fill="#70559b" d="M26 32H34V40H42V48H34V56H26V48H18V40H26Z"/>
 <circle cx="74" cy="38" r="6" fill="#ff729e"/><circle cx="62" cy="49" r="5" fill="#73e3cf"/><path d="M47 54h6M20 30l4-3"/></g>`,
    ],
    mic: [
      "Микрофон",
      `<g transform="rotate(18 50 50)"><rect x="31" y="8" width="38" height="58" rx="19" fill="#ff91b6"/>
 <path d="M22 42C22 87 78 87 78 42M50 76V90M32 91H68" fill="none" stroke-width="6"/><path d="M31 30h12m-12 10h10m28-10H57m12 10H59" stroke-width="3"/>
 <path d="M40 23q4-7 11-7" stroke="white" fill="none" stroke-width="4"/><path d="M36 50q3 10 14 10t14-10" fill="#fff2e4" stroke="none"/></g>`,
    ],
    present: [
      "Подарок",
      `<path fill="#ffe598" d="M15 39H85V88H15Z"/><path fill="#ff7192" d="M42 38H58V88H42Z"/>
 <path fill="#ff86a6" d="M51 31C11 37 9 9 29 10Q41 10 51 31C91 37 93 9 73 10Q61 10 51 31Z"/><path d="M27 21L44 30M74 21L59 30" fill="none"/>
 <rect x="9" y="30" width="82" height="18" rx="4" fill="#fff8d8"/><rect x="40" y="29" width="20" height="19" fill="#ff7592"/>
 <path d="M22 56v17" stroke="white" stroke-width="4"/>`,
    ],
    star: [
      "Звезда",
      `<path fill="#ffbd6a" d="M49 10L63 36L94 39L72 61L77 91L49 76L22 91L27 61L5 39L36 36Z"/>
 <path fill="#ffe891" d="M49 7L63 33L94 36L72 55L77 85L49 70L22 85L27 55L5 36L36 33Z"/>
 <path d="M37 45v5M61 45v5M44 55q5 7 11 0" fill="none"/><path stroke="white" d="M25 42l13-3M44 31l5-11" />`,
    ],
    crown: [
      "Корона",
      `<path fill="#ffcf70" d="M18 72L8 29L32 44L50 14L68 44L92 29L82 72Z"/>
 <path fill="#fff0a7" d="M17 69H83V82H17ZM8 24a5 5 0 1 0 .1 0M92 24a5 5 0 1 0 .1 0M50 8a5 5 0 1 0 .1 0"/>
 <path fill="#ff6895" d="M50 38L59 50L50 62L41 50Z"/><path d="M26 54l2 5M74 54l-2 5"/>`,
    ],
    heart: [
      "Сердце",
      `<path fill="#f35f8e" d="M50 31C12-17-24 47 50 90C124 47 88-17 50 31Z"/><path d="M20 40Q22 25 34 29M25 52l3 3" fill="none" stroke="white" stroke-width="6"/><path d="M65 64l10-9" stroke="#ffbfc4" stroke-width="5"/>`,
    ],
  };
  function blossom(x, y, r, petal, core) {
    return `<g transform="translate(${x} ${y}) scale(${r / 25})" stroke="#a5385c" stroke-width="1.7">${[0, 72, 144, 216, 288].map((a) => `<ellipse rx="11" ry="13" cy="-13" transform="rotate(${a})" fill="${petal}"/>`).join("")}<circle r="8" fill="${core}"/><circle r="2" cx="-2" cy="-3" fill="#fff9cc" stroke="none"/></g>`;
  }
  const buttercups = `<g stroke="#296558" fill="#6cce98" stroke-width="2.8"><path d="M50 88Q32 59 4 62Q9 84 50 88M54 83Q67 54 94 49Q88 77 54 83M28 42Q2 44 2 16Q22 17 28 42M68 34Q70 5 91 8Q87 28 68 34"/></g>${blossom(30, 46, 24, "#fe94b7", "#ffe186")}${blossom(54, 24, 20, "#fff6d8", "#ffac65")}${blossom(77, 44, 19, "#ff638e", "#ffd787")}${blossom(52, 59, 25, "#fff5ec", "#ffca55")}`;
  stickers.bouquet = ["Букет", buttercups];
  const flavors = {
    bloom: { name: "Цветочный клуб", pin: "bouquet", hue: "#ff9db7", card: "cat", tone: "soft", finish: "bubble" },
    circuit: { name: "Синтвейв", pin: "lightning", hue: "#3ce7dc", card: "pad", tone: "button", finish: "signal" },
    gala: { name: "Бенефис", pin: "gem", hue: "#f2ca78", card: "crown", tone: "wood", finish: "glass" },
    clean: { name: "В эфире", pin: "notch", hue: "#beb6ff", card: "star", tone: "off", finish: "bubble" },
  };
  function flowers() {
    return svg(
      `<g opacity=".74"><path d="M2 91Q45 57 60 3" fill="none" stroke="#8da778" stroke-width="1.9"/><path fill="#8bb591" d="M24 71Q1 65 4 39Q26 45 24 71M38 52Q56 28 84 37Q74 56 38 52M19 78Q48 62 61 80Q43 93 19 78M48 33Q26 14 41 0Q49 12 48 33"/></g>${blossom(25, 42, 19, "#fff9e9", "#ffcb6b")}${blossom(62, 23, 17, "#ffb8bf", "#f49e5c")}${blossom(56, 76, 15, "#fff9ed", "#ffc268")}`,
    );
  }
  function scenery(theme) {
    if (theme === "bloom") return `<span class="floral">${flowers()}</span><span class="floral end">${flowers()}</span>`;
    if (theme === "circuit") return '<div class="sun"></div><div class="perspective"></div>';
    if (theme === "gala") return '<div class="rays"></div>';
    return "";
  }

  function picture(id, icons) {
    if (id === "notch")
      return svg('<path fill="#fff" stroke="#484064" stroke-width="5" stroke-linejoin="round" d="M12 16H88L50 88Z"/>');
    if (id === "bouquet") return svg(buttercups);
    if (Object.hasOwn(stickers, id))
      return svg(`<g stroke="#653048" stroke-width="3.55" stroke-linecap="round" stroke-linejoin="round">${stickers[id][1]}</g>`);
    if (Object.hasOwn(icons, id)) return `<span class="stamp">${icons[id]}</span>`;
    return "";
  }
  return { flavors, scenery, picture, names: Object.fromEntries(Object.entries(stickers).map(([k, v]) => [k, v[0]])) };
})();
