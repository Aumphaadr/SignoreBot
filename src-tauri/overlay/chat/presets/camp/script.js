// Входная отметка отличает новую реплику от истории и перерисовки настроек.
const camp = document.getElementById("chat");
let dimLantern;
document.addEventListener("chat:row", ({ detail: { entry, row } }) => {
  if (!entry.toHost || !row.classList.contains("arriving")) return;
  if (camp.dataset.ornaments !== "true" || camp.dataset.optionMentionLamp !== "true") return;
  clearTimeout(dimLantern);
  camp.classList.add("lantern-lit");
  dimLantern = setTimeout(() => camp.classList.remove("lantern-lit"), 2400);
});
