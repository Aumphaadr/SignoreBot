// Пересчитываем видимый порядок после добавления, удаления и истечения срока.
document.addEventListener("chat:layout", ({ detail }) => {
  let previous;
  for (const row of detail.rows) {
    const gap = previous ? Number(row.dataset.timestamp) - Number(previous.dataset.timestamp) : 0;
    const continues = Boolean(previous && row.dataset.userId
      && row.dataset.userId === previous.dataset.userId
      && row.dataset.kind === "message" && previous.dataset.kind === "message"
      && row.dataset.reply === "false" && previous.dataset.reply === "false"
      && gap >= 0 && gap < 60_000);
    row.dataset.continued = String(continues);
    previous = row;
  }
});
