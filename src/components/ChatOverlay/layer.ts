import type { ChatStyle } from "../../api";
import type { DemoRow, demoAssets } from "./examples";
import "../../../src-tauri/overlay/chat/host.js";

export type Size = { width: number; height: number };
export type Snapshot = { now: number; rows: DemoRow[]; generation: number; moderation: number };
export type FrameReport = { type: string; text?: string; clipped?: boolean; failedFonts?: string[] };
export interface Layer {
  configure(layer: { style: ChatStyle }, snapshot: Snapshot): void;
  update(snapshot: Snapshot): void;
  destroy(): void;
}
declare global {
  interface Window {
    SignoreChatLayer: new (root: HTMLElement, url: string, report: (r: FrameReport) => void, assets: typeof demoAssets) => Layer;
  }
}
export const chatFrameUrl = (port: number) => "http://127.0.0.1:" + port + "/chat-frame";
