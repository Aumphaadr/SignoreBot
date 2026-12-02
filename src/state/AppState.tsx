// Глобальное состояние панели: конфиг (с автосохранением по секциям) и
// статус ядра. Секция сохраняется целиком через `config_set_section`;
// правки в UI применяются оптимистично, ошибка сохранения — тост.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errText, type ChangedWhat, type Config, type ConfigSection, type CoreStatus } from "../api";
import { useNotification, NOTIFICATION_TYPES } from "../components/Notification";

interface AppStateValue {
  config: Config;
  status: CoreStatus | null;
  /** Заменить секцию (и сохранить). */
  setSection: <K extends ConfigSection>(section: K, value: Config[K]) => void;
  /** Обновить секцию функцией от текущего значения. */
  updateSection: <K extends ConfigSection>(section: K, fn: (prev: Config[K]) => Config[K]) => void;
  reloadConfig: () => Promise<void>;
  reloadStatus: () => Promise<void>;
  /** Подписка на «что-то изменилось». */
  onChanged: (what: ChangedWhat, cb: () => void) => () => void;
}

const Ctx = createContext<AppStateValue | null>(null);

export function useAppState(): AppStateValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAppState вне AppStateProvider");
  return v;
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const { showNotification } = useNotification();
  const [config, setConfig] = useState<Config | null>(null);
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const latestStatusRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const listeners = useRef(new Map<ChangedWhat, Set<() => void>>());
  const pending = useRef(new Map<ConfigSection, ReturnType<typeof setTimeout>>());
  // Сколько наших собственных сохранений ещё не отозвалось событием "config":
  // такие события не должны перезагружать конфиг (иначе затрут правки соседних секций).
  const selfSaves = useRef(0);
  const saveQueue = useRef(Promise.resolve());
  const queuedSaves = useRef(0);
  const editVersion = useRef(0);
  const localEdits = useRef(new Map<ConfigSection, {value: Config[ConfigSection]}>());
  const configRef = useRef<Config | null>(null);
  configRef.current = config;

  const reloadConfig = useCallback(async () => {
    try {
      const c = await api.configGet();
      // Фоновое событие Twitch может обновить конфиг, пока правки панели ждут записи.
      const merged = { ...c, ...Object.fromEntries(Array.from(localEdits.current, ([key, edit]) => [key, edit.value])) };
      configRef.current = merged;
      setConfig(merged);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  const reloadStatus = useCallback(async () => {
    const request = ++latestStatusRequest.current;
    try {
      const next = await api.status();
      if (request === latestStatusRequest.current) setStatus(next);
    } catch (e) {
      console.error("status", e);
    }
  }, []);

  useEffect(() => {
    void reloadConfig();
    void reloadStatus();
    let unlisten: (() => void) | undefined;
    void api.onChanged((what) => {
      if (what === "config") {
        if (selfSaves.current > 0) selfSaves.current -= 1;
        else void reloadConfig();
      }
      if (what === "auth" || what === "server" || what === "overlays" || what === "eventsub" || what === "runtime" || what === "updates") void reloadStatus();
      listeners.current.get(what)?.forEach((cb) => cb());
    }).then((u) => (unlisten = u));
    const t = setInterval(() => void reloadStatus(), 15000);
    return () => {
      unlisten?.();
      clearInterval(t);
    };
  }, [reloadConfig, reloadStatus]);

  const flush = useCallback(
    (section: ConfigSection) => {
      const edit = localEdits.current.get(section);
      if (!edit) return;
      const version = editVersion.current;
      queuedSaves.current++;
      saveQueue.current = saveQueue.current.then(async () => {
        selfSaves.current++;
        try {
          const saved = await api.configSetSection(section, edit.value);
          if (localEdits.current.get(section) === edit) localEdits.current.delete(section);
          // Только последний ответ может заменить локальный конфиг целиком.
          if (queuedSaves.current === 1 && !pending.current.size && version === editVersion.current) {
            configRef.current = saved;
            setConfig(saved);
          }
        } catch (e) {
          selfSaves.current = Math.max(0, selfSaves.current - 1);
          showNotification(`Не удалось сохранить «${section}»: ${errText(e)}`, NOTIFICATION_TYPES.ERROR, 5000);
          if (localEdits.current.get(section) === edit) localEdits.current.delete(section);
          await reloadConfig();
        } finally {
          queuedSaves.current--;
        }
      });
    },
    [reloadConfig, showNotification],
  );

  const setSection = useCallback(
    <K extends ConfigSection>(section: K, value: Config[K]) => {
      if (!configRef.current) return;
      editVersion.current++;
      localEdits.current.set(section, { value });
      const next = { ...configRef.current, [section]: value };
      configRef.current = next;
      setConfig(next);
      const old = pending.current.get(section);
      if (old) clearTimeout(old);
      // Пресет попадает в конфиг по явному нажатию. Черновик редактор хранит отдельно.
      const delayMs = section === "chatOverlay" ? 0 : 250;
      pending.current.set(
        section,
        setTimeout(() => {
          pending.current.delete(section);
          flush(section);
        }, delayMs),
      );
    },
    [flush],
  );

  const updateSection = useCallback(
    <K extends ConfigSection>(section: K, fn: (prev: Config[K]) => Config[K]) => {
      const cur = configRef.current;
      if (!cur) return;
      setSection(section, fn(cur[section]));
    },
    [setSection],
  );

  const onChanged = useCallback((what: ChangedWhat, cb: () => void) => {
    let set = listeners.current.get(what);
    if (!set) {
      set = new Set();
      listeners.current.set(what, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  }, []);

  const value = useMemo<AppStateValue | null>(
    () => (config ? { config, status, setSection, updateSection, reloadConfig, reloadStatus, onChanged } : null),
    [config, status, setSection, updateSection, reloadConfig, reloadStatus, onChanged],
  );

  if (!value) {
    return (
      <div className="loading-screen">
        <div className="loading-spinner"></div>
        <p>{error ? `Ошибка загрузки конфигурации: ${error}` : "Загрузка конфигурации..."}</p>
        {error && <button onClick={() => void reloadConfig()}>Повторить</button>}
      </div>
    );
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
