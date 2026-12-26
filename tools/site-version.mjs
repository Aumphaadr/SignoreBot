// Во время разработки ссылки на скачивание и проверка обновлений остаются
// на последнем выпуске с датой. При релизе обязателен точный номер пакета.
export function siteVersion(version, changelog) {
  if (!version.endsWith("-dev")) return version;
  const release = /^## (\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}\s*$/m.exec(changelog);
  if (!release) throw Error("В CHANGELOG.md нет выпущенной версии для сайта");
  return release[1];
}
