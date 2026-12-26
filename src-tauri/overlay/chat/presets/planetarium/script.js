// Пропускаем историю при смене пресета и повторной отрисовке ленты.
const chat = document.getElementById("chat");
const meteor = chat.querySelector(".meteor");
document.addEventListener("chat:row", ({ detail: { entry, row } }) => {
  if (!entry.toHost || !row.classList.contains("arriving")) return;
  if (chat.dataset.motion !== "true" || chat.dataset.ornaments !== "true" || chat.dataset.optionMeteor !== "true") return;
  meteor?.animate([
    { opacity: 0, transform: "translate(0, 0) rotate(-18deg)" },
    { opacity: 1, offset: .3 },
    { opacity: 0, transform: "translate(-120px, 39px) rotate(-18deg)" }
  ], { duration: 950, easing: "ease-out" });
});
