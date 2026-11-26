/**
 * Studio'nun klavye kısayolları ve başlıktaki yol: Ctrl+K ana sayfa araması, Ctrl+F ayar araması
 * (sayfa açık değilse önce oraya geçilir, kutu açılınca odaklanır). Sayfalar başlıktaki yola kendi alt
 * bölümünü yazar ("Ayarlar / Bildirimler").
 */
import { useEffect } from "react";
import { create } from "zustand";

export type FocusTarget = "home" | "settings";

/** Sayfa daha açılmadıysa odak isteği burada bekler */
let pending: FocusTarget | null = null;
const EVT = "studio:focus";

export function requestFocus(target: FocusTarget) {
  pending = target;
  window.dispatchEvent(new CustomEvent(EVT, { detail: target }));
}

/** Arama kutusu: kendisi için gelen (ya da açılmadan önce bekleyen) odak isteğinde odaklanır */
export function useFocusRequest(target: FocusTarget, input: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const take = () => {
      if (pending !== target) return;
      pending = null;
      input.current?.focus();
      input.current?.select();
    };
    // Sayfa geçişi bitmeden odak kaçmasın diye bir kare sonra
    const t = window.setTimeout(take, 30);
    window.addEventListener(EVT, take);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener(EVT, take);
    };
  }, [target, input]);
}

/** Başlıktaki yolun ikinci parçası: sayfa yazar, basınca `onClick` */
export const useCrumb = create<{ sub: { label: string; onClick?: () => void } | null }>(() => ({ sub: null }));
