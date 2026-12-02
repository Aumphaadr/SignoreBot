import { useState } from "react";
import { errText, type ChatStyle } from "../../api";
import { copyText } from "../../api/clipboard";
import Modal from "../Common/Modal";
import Icon from "../Icon";
import { NOTIFICATION_TYPES, useNotification } from "../Notification";
import { formatCode } from "./styleCode";

export default function CopyCodeDialog({ style, onClose }: { style: ChatStyle; onClose: () => void }) {
  const { showNotification } = useNotification();
  const [request, setRequest] = useState("");
  const [copying, setCopying] = useState(false);

  const copy = async (wishes: string) => {
    if (copying) return;
    setCopying(true);
    try {
      await copyText(formatCode(style, wishes));
      showNotification(wishes ? "Запрос и код скопированы" : "Код пресета скопирован", NOTIFICATION_TYPES.SUCCESS, 2500);
      onClose();
    } catch (e) {
      setCopying(false);
      showNotification(errText(e), NOTIFICATION_TYPES.ERROR, 5000);
    }
  };

  return <Modal isOpen size="small" title="Скопировать код пресета" onClose={onClose}>
    <form className="co-copy-form" onSubmit={e => { e.preventDefault(); if (request.trim()) void copy(request.trim()); }}>
      <label htmlFor="co-copy-request">Что вы хотите изменить в пресете?</label>
      <textarea id="co-copy-request" autoFocus rows={4} value={request} onChange={e => setRequest(e.target.value)}
        placeholder="Например, сделай фон полупрозрачным, а появление сообщений — плавнее." />
      <div className="co-bar">
        <button type="submit" className="primary" disabled={copying || !request.trim()}><Icon name="copy" /> Скопировать запрос и код</button>
        <button type="button" disabled={copying} onClick={() => void copy("")}>Скопировать только код</button>
      </div>
    </form>
  </Modal>;
}
