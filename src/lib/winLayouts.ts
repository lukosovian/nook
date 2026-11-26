/**
 * Pencere düzenleri: açık uygulama pencerelerinin yerini adıyla kaydet ("İş", "Oyun"…), tek tıkla geri koy.
 * Geri koyarken yalnızca açık olan pencereler taşınır; açık olmayan uygulamalar kartta söylenir.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { layoutCapture, layoutRestore, type WinEntry } from "./bridge";
import { useNook } from "../store/nook";
import { tt } from "./i18n";

export interface WinLayout {
  id: string;
  name: string;
  entries: WinEntry[];
  at: number;
}

/** Kontrol panelindeki listeye sığsın */
export const MAX_LAYOUTS = 6;

interface LayoutStore {
  layouts: WinLayout[];
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
}

export const useWinLayouts = create<LayoutStore>()(
  persist(
    (set) => ({
      layouts: [],
      rename: (id, name) => set((s) => ({ layouts: s.layouts.map((l) => (l.id === id ? { ...l, name } : l)) })),
      remove: (id) => set((s) => ({ layouts: s.layouts.filter((l) => l.id !== id) })),
    }),
    { name: "nook-win-layouts", partialize: (s) => ({ layouts: s.layouts }) },
  ),
);

/** Şu anki pencereleri kaydeder; `id` verilirse o düzenin üstüne yazar. Kaç pencere kaydedildi */
export async function saveLayout(name: string, id?: string): Promise<number> {
  const entries = await layoutCapture();
  if (!entries.length) return 0;
  useWinLayouts.setState((s) => {
    const prev = id ? s.layouts.find((l) => l.id === id) : null;
    const next: WinLayout = { id: prev?.id ?? crypto.randomUUID(), name: prev?.name ?? name, entries, at: Date.now() };
    return { layouts: prev ? s.layouts.map((l) => (l.id === prev.id ? next : l)) : [...s.layouts, next].slice(-MAX_LAYOUTS) };
  });
  return entries.length;
}

/** Düzeni geri koyar ve sonucu kartla söyler */
export async function restoreLayout(id: string) {
  const layout = useWinLayouts.getState().layouts.find((l) => l.id === id);
  if (!layout) return;
  const { moved, missing } = await layoutRestore(layout.entries);
  useNook.getState().pushToast({
    kind: "chat",
    title: tt("{0} düzeni yerleşti", layout.name),
    detail: missing.length ? tt("{0} pencere yerinde · açık değil: {1}", moved, missing.slice(0, 3).join(", ")) : tt("{0} pencere yerinde", moved),
    ms: 4500,
  });
}

/** Yeni düzen için kullanılmayan bir ad: "Düzen 1", "Düzen 2"… */
export function nextLayoutName(layouts: WinLayout[]) {
  let n = layouts.length + 1;
  while (layouts.some((l) => l.name === tt("Düzen {0}", n))) n++;
  return tt("Düzen {0}", n);
}
