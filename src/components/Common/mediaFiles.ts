import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, errText, type MediaFile } from "../../api";
import type { fileKind } from "../../api/defaults";
import { useNotification, NOTIFICATION_TYPES } from "../Notification";

type Kind = ReturnType<typeof fileKind>;

export function useMediaFiles() {
  const { showNotification } = useNotification();
  const [files, setFiles] = useState<MediaFile[]>([]);
  const reload = useCallback(async () => {
    try { setFiles(await api.mediaList()); } catch (e) { showNotification(`Список медиа: ${errText(e)}`, NOTIFICATION_TYPES.ERROR); }
  }, [showNotification]);
  useEffect(() => { void reload(); }, [reload]);
  return { files, reload };
}

export async function pickAndImport(accept: Kind | "font" | "all" | null, showNotification: ReturnType<typeof useNotification>["showNotification"]): Promise<MediaFile[]> {
  const fonts = { name: "Шрифты", extensions: ["ttf", "otf", "woff", "woff2"] };
  const filters =
    accept === "font" ? [fonts]
    : accept === "video" ? [{ name: "Видео", extensions: ["mp4", "webm", "mov", "m4v"] }]
    : accept === "audio" ? [{ name: "Аудио", extensions: ["mp3", "wav", "ogg", "m4a", "flac", "opus"] }]
    : accept === "image" ? [{ name: "Картинки", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] }]
    : [{ name: "Медиа", extensions: ["mp4", "webm", "mov", "m4v", "mp3", "wav", "ogg", "m4a", "flac", "opus", "png", "jpg", "jpeg", "gif", "webp", "bmp", ...(accept === "all" ? fonts.extensions : [])] }];
  const picked = await open({ multiple: accept !== "font", filters });
  if (!picked) return [];
  const paths = Array.isArray(picked) ? picked : [picked];
  const r = await api.mediaImport(paths);
  r.errors.forEach((e) => showNotification(`${e}`, NOTIFICATION_TYPES.ERROR, 5000));
  if (r.files.length) showNotification(`Добавлено файлов: ${r.files.length}`, NOTIFICATION_TYPES.SUCCESS, 2000);
  return r.files.filter(f => accept === "all" || (accept === "font" ? f.kind === "font" : f.kind !== "font"));
}
