import { useEffect, useState } from "react";
import { api } from "../../api";
import "../../../src-tauri/overlay/fonts.js";

interface FontLoader {
  resolve(values: string[]): Promise<{ families: string[]; failed: boolean }>;
  release(): void;
}

const { SignoreFonts } = globalThis as typeof globalThis & {
  SignoreFonts: new (url: typeof api.mediaUrl) => FontLoader;
};

// У каждой открытой области предпросмотра свой срок жизни файла шрифта.
export function usePreviewFont(value?: string) {
  const [font, setFont] = useState<{ value: string; family: string; failed: boolean }>();
  useEffect(() => {
    if (!value) return;
    let active = true;
    const loader = new SignoreFonts(api.mediaUrl);
    void loader.resolve([value]).then(({ families, failed }) => {
      if (active) setFont({ value, family: families[0], failed });
    });
    return () => {
      active = false;
      loader.release();
    };
  }, [value]);
  return font?.value === value ? font : undefined;
}
