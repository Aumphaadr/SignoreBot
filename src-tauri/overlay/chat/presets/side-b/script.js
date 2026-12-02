const cassette = document.getElementById("chat");
let reelAngle = 0;

document.addEventListener("chat:row", ({ detail: { row } }) => {
  if (!row.classList.contains("arriving")) return;
  if (cassette.dataset.motion !== "true" || cassette.dataset.ornaments !== "true" || cassette.dataset.optionReelMotion !== "true") return;
  reelAngle += 28;
  cassette.style.setProperty("--reel-angle", reelAngle + "deg");
});
