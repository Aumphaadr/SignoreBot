import { useState } from "react";
import { errText, type Roulette, type RouletteCell } from "../../api";
import { newId } from "../../api/defaults";
import { pickAndImport, useMediaFiles } from "../Common/mediaFiles";
import Modal, { ModalActions } from "../Common/Modal";
import Icon from "../Icon";
import { NOTIFICATION_TYPES, useNotification } from "../Notification";
import Tooltip from "../Tooltip";
import { Picture, Sample, Toggle, Tool } from "./Controls";
import { artNames, kit, makeCell, type Url } from "./model";

export type Edit = { target: "cell"; cell?: RouletteCell } | { target: "pin" | "common" };
export type Patch = (p: Partial<Roulette>) => void;
type Props = { r: Roulette; url: Url; patch: Patch };
const valid = (w: number) => Number.isInteger(w) && w >= 1 && w <= 10000;
const weightHint =
  "Чем больше вес, тем выше шанс. Вес 2 даёт вдвое больше шансов, чем вес 1. Введите целое число от 1 до 10 000.";

export function PictureEditor({ r, url, patch, edit, close }: Props & { edit: Edit; close: () => void }) {
  const { showNotification } = useNotification();
  const { files, reload } = useMediaFiles();
  const isCell = edit.target === "cell",
    common = edit.target === "common",
    pin = edit.target === "pin";
  const [draft, setDraft] = useState<RouletteCell>(() =>
    edit.target === "cell" ? (edit.cell ?? makeCell()) : makeCell(r.cells[0]?.text || "Пример", r[edit.target]),
  );
  const [replace, setReplace] = useState(false);
  const [query, setQuery] = useState("");
  const pick = (art: string) => setDraft((prev) => ({ ...prev, art }));
  const importFile = async () => {
    try {
      const [file] = await pickAndImport("image", showNotification);
      if (file) {
        pick("media:" + file.name);
        setQuery("");
        void reload();
      }
    } catch (e) {
      showNotification(errText(e), NOTIFICATION_TYPES.ERROR);
    }
  };
  const id = pin && draft.art === "theme" ? kit.skins[r.skin].pin : kit.pictureId(r, draft);
  const issue =
    (isCell &&
      (!draft.text.trim()
        ? "Укажите текст результата."
        : !valid(draft.weight)
          ? "Введите целый вес от 1 до 10 000."
          : draft.hideText && id === "none"
            ? "Добавьте картинку или разрешите показ текста."
            : "")) ||
    (common && id === "none" && r.cells.some((c) => c.hideText && (replace || c.art === "inherit"))
      ? "У некоторых ячеек скрыта подпись. Оставьте для них картинку."
      : "");
  const save = () => {
    if (issue) return;
    if (pin) patch({ pin: draft.art });
    else if (common) patch({ common: draft.art, cells: replace ? r.cells.map((c) => ({ ...c, art: "inherit" })) : r.cells });
    else {
      const next = { ...draft, text: draft.text.trim() };
      patch({
        cells: r.cells.some((c) => c.id === next.id) ? r.cells.map((c) => (c.id === next.id ? next : c)) : [...r.cells, next],
      });
    }
    close();
  };
  const button = (key: string, name: string, icon?: React.ReactNode) => (
    <Tooltip key={key} inline text={name}>
      <button type="button" className="rt-picture" aria-label={name} aria-pressed={draft.art === key} onClick={() => pick(key)}>
        {icon ?? <Picture id={key} url={url} />}
      </button>
    </Tooltip>
  );
  const images = files.filter((f) => f.kind === "image");
  const title =
    edit.target === "cell" ? (edit.cell ? "Изменить ячейку" : "Добавить ячейку") : common ? "Общая картинка" : "Указатель";
  return (
    <Modal isOpen title={title} onClose={close}>
      <ModalActions>
        <button className="primary" onClick={save} disabled={!!issue}>
          <Icon name="save" /> Сохранить
        </button>
      </ModalActions>
      <div className="rt-dialog">
        <div className="rt-art-editor">
          <div>
            {pin ? (
              <div className="rt-sample">
                <Picture id={id} url={url} />
              </div>
            ) : (
              <Sample r={{ ...r, showOdds: false }} cell={{ ...draft, text: draft.text || "Ваш текст" }} url={url} />
            )}
            <small>
              {draft.art === "inherit" ? "Общая · " : ""}
              {artNames[id] ?? (id === "none" ? "Без картинки" : id === "notch" ? "Стрелка" : id.slice(6))}
            </small>
          </div>
          {isCell ? (
            <div className="rt-fields">
              <label>
                Текст на ячейке
                <textarea
                  autoFocus
                  rows={3}
                  maxLength={96}
                  value={draft.text}
                  placeholder="Например, нарисуй кота с закрытыми глазами"
                  onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                />
              </label>
              <div className="rt-line">
                <Toggle value={draft.hideText} set={(hideText) => setDraft({ ...draft, hideText })}>
                  Только картинка
                </Toggle>
                <Tooltip text="Текст сохранится для итоговой плашки и истории." />
              </div>
              <div className="rt-line rt-fit">
                <label>
                  Картинка
                  <select
                    value={draft.cover ? "cover" : "contain"}
                    onChange={(e) => setDraft({ ...draft, cover: e.target.value === "cover" })}
                  >
                    <option value="contain">Целиком</option>
                    <option value="cover">Заполнить</option>
                  </select>
                </label>
                <label>
                  Вес
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={draft.weight || ""}
                    disabled={r.equal}
                    onChange={(e) => setDraft({ ...draft, weight: Number(e.target.value) })}
                  />
                </label>
              </div>
            </div>
          ) : common ? (
            <div className="rt-fields">
              <h4>Один рисунок на всю ленту</h4>
              <p>
                Новые ячейки наследуют общую картинку. Сейчас её используют {r.cells.filter((c) => c.art === "inherit").length} из{" "}
                {r.cells.length}.
              </p>
              {!!r.cells.length && (
                <Toggle value={replace} set={setReplace}>
                  Заменить картинки во всех ячейках
                </Toggle>
              )}
            </div>
          ) : (
            <p>Указатель качается при прохождении стыка. Лучше всего подойдёт PNG или WebP с прозрачным фоном.</p>
          )}
        </div>
        {issue && <p className="rt-issue" role="status">{issue}</p>}
        <div className="rt-gallery">
          {pin && button("theme", "Из темы", <Icon name="palette" />)}
          {pin && button("notch", "Стрелка")}
          {isCell && button("inherit", "Общая картинка", <Icon name="layers" />)}
          {!pin && button("none", "Без картинки", <Icon name="circle-minus" />)}
          {Object.entries(artNames).map(([k, name]) => button(k, name))}
        </div>
        <div className="rt-line rt-between">
          <h4>Медиа</h4>
          <button onClick={() => void importFile()}>
            <Icon name="upload" />
            Добавить с компьютера
          </button>
        </div>
        {images.length > 12 && (
          <input type="search" placeholder="Поиск по картинкам" value={query} onChange={(e) => setQuery(e.target.value)} />
        )}
        {images.length > 0 && (
          <div className="rt-gallery">
            {images
              .filter((f) => f.name.toLowerCase().includes(query.toLowerCase()))
              .map((f) => button("media:" + f.name, f.name))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function Weight({ c, equal, change }: { c: RouletteCell; equal: boolean; change: (n: number) => void }) {
  const [input, setInput] = useState<string | null>(null);
  return (
    <input
      type="number"
      aria-label={`Вес · ${c.text}`}
      min={1}
      max={10000}
      step={1}
      disabled={equal || !c.enabled}
      value={equal ? 1 : (input ?? c.weight)}
      onChange={(e) => {
        setInput(e.target.value);
        if (valid(e.target.valueAsNumber)) change(e.target.valueAsNumber);
      }}
      onBlur={() => setInput(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    />
  );
}

export function Cells({ r, url, patch, edit }: Props & { edit: (target: Edit) => void }) {
  const { showConfirm } = useNotification();
  const change = (c: RouletteCell, value: Partial<RouletteCell>) =>
    patch({ cells: r.cells.map((x) => (x.id === c.id ? { ...c, ...value } : x)) });
  return (
    <div className="rt-fields">
      <div className="rt-line rt-between">
        <div className="rt-line">
          <Toggle value={r.equal} set={(equal) => patch({ equal })}>
            Равные шансы
          </Toggle>
          <Tooltip text="Все включённые ячейки участвуют наравне. Ручные веса сохранятся." />
        </div>
        <div className="rt-line">
          <button onClick={() => edit({ target: "common" })}>
            <Icon name="image" />
            Общая картинка
          </button>
          <button onClick={() => edit({ target: "cell" })}>
            <Icon name="plus" />
            Добавить ячейку
          </button>
        </div>
      </div>
      {r.cells.length > 0 && (
        <div className="rt-table">
          <div className="rt-row rt-head">
            <span>Ячейка</span>
            <span>
              Вес <Tooltip text={weightHint} />
            </span>
            <span>
              Шанс <Tooltip text="Вес делится на сумму весов всех включённых ячеек. На экране проценты округлены." />
            </span>
            <span>В игре</span>
          </div>
          {r.cells.map((c, index) => {
            const percent = kit.chance(r, c);
            const open = () => edit({ target: "cell", cell: c });
            return (
              <article className={`rt-row${c.enabled ? "" : " rt-inactive"}`} key={c.id}>
                <button className="rt-picture" aria-label={`Картинка · ${c.text}`} onClick={open}>
                  <Picture id={kit.pictureId(r, c)} url={url} />
                </button>
                <button className="rt-caption" onClick={open}>
                  {c.text}
                  {c.hideText && <small>Только картинка</small>}
                </button>
                <Weight c={c} equal={r.equal} change={(weight) => change(c, { weight })} />
                <div className="rt-odds">
                  <div>
                    <i style={{ width: percent + "%" }} />
                  </div>
                  {kit.percentage(percent)}
                </div>
                <Toggle label={`В игре · ${c.text}`} value={c.enabled} set={(enabled) => change(c, { enabled })} />
                <div className="rt-tools">
                  <Tool icon="pencil" label="Изменить ячейку" click={open} />
                  <Tool
                    icon="copy"
                    label="Дублировать ячейку"
                    click={() => {
                      const cells = r.cells.slice();
                      cells.splice(index + 1, 0, { ...c, id: newId("cell") });
                      patch({ cells });
                    }}
                  />
                  <Tool
                    icon="trash"
                    danger
                    label="Удалить ячейку"
                    click={() =>
                      showConfirm(`Удалить ячейку «${c.text}»? Шансы остальных ячеек изменятся.`, () =>
                        patch({ cells: r.cells.filter((x) => x.id !== c.id) }),
                      )
                    }
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
