import Icon from "../Icon";
import { createContext, useContext, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./Modal.css";

type Size = "small" | "medium" | "large" | "xlarge";

const HeaderSlot = createContext<HTMLDivElement | null>(null);

/** Кнопки в шапке модального окна (рендерятся из содержимого через портал). */
export function ModalActions({ children }: { children: ReactNode }) {
  const el = useContext(HeaderSlot);
  if (!el) return <>{children}</>;
  return createPortal(children, el);
}

function keepFocus(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab") return;
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], iframe, [tabindex], [contenteditable="true"]',
  )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") && el.getClientRects().length);
  const first = controls[0], last = controls[controls.length - 1];
  if (first && document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

/** Модальное окно. Закрывается по Esc и по клику на затемнение
 *  (а не по любому mousedown вне контента — иначе confirm/тултипы закрывали редактор). */
export default function Modal({ isOpen, onClose, title, children, size = "medium", suspended = false }: { isOpen: boolean; onClose: () => void; title: ReactNode; children: ReactNode; size?: Size; suspended?: boolean }) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!isOpen || suspended) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeRef.current(); };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
  }, [isOpen, suspended]);
  if (!isOpen) return null;
  return (
    <div className="modal-overlay" inert={suspended} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal-content modal-${size}`} role="dialog" aria-modal={!suspended} aria-labelledby={titleId} onKeyDown={keepFocus}>
        <div className="modal-header">
          <h3 id={titleId}>{title}</h3>
          <div className="modal-header-actions" ref={setSlot} />
          <button type="button" className="modal-close-btn" aria-label="Закрыть" onClick={onClose}><Icon name="x" /></button>
        </div>
        <HeaderSlot.Provider value={slot}>
          <div className="modal-body">{children}</div>
        </HeaderSlot.Provider>
      </div>
    </div>
  );
}
