/**
 * İnternet kesildi kapsülü: bağlantı kopunca kapalı adada "Bağlantı yok · 2 dk" (süre sayar);
 * geri gelince kesinti süresi ve 1.1.1.1'e kısa ping'le bir kart. Ayarlar › Bildirimler'den kapatılır.
 */
import { create } from "zustand";
import { netPing } from "./bridge";
import { useNook } from "../store/nook";
import { tt } from "./i18n";

/** Rust iki tur (6 sn) üst üste çevrimdışı görünce haber verir; kesinti o kadar önce başladı */
const SETTLE_MS = 6000;

export const useNetDrop = create<{ since: number | null }>(() => ({ since: null }));

/** "45 sn", "2 dk", "1 sa 5 dk" */
export function downText(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return tt("{0} sn", s);
  const m = Math.floor(s / 60);
  return m < 60 ? tt("{0} dk", m) : tt("{0} sa {1} dk", Math.floor(m / 60), m % 60);
}

/** Bağlantı durumu değişti (ilk okuma dahil) */
export function noteOnline(online: boolean, first = false) {
  const { since } = useNetDrop.getState();
  if (!online) {
    if (since === null) useNetDrop.setState({ since: Date.now() - (first ? 0 : SETTLE_MS) });
    return;
  }
  if (since === null) return;
  useNetDrop.setState({ since: null });
  const { settings, pushToast } = useNook.getState();
  if (!settings.netCapsule || !settings.events) return;
  const down = downText(Date.now() - since);
  void netPing()
    .catch(() => null)
    .then((ms) =>
      pushToast({
        kind: "online",
        title: tt("İnternet geri geldi"),
        detail: ms != null ? tt("{0} kesikti · ping {1} ms", down, ms) : tt("{0} kesikti", down),
        ms: 5000,
      }),
    );
}
