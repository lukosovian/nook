/**
 * Pil bakımı (yalnızca laptop; pil yoksa hiçbir şey görünmez):
 *  - Şarjdayken üst sınıra (%80) gelince "fişi çekebilirsin", pildeyken alt sınıra (%20) inince "şarja tak" kartı.
 *    Kart yalnızca sınır geçilince bir kez çıkar; Nook açılırken zaten sınırın ötesindeyse çıkmaz.
 *  - Haftada bir pilin tam dolu kapasitesi tasarım kapasitesiyle karşılaştırılıp saklanır (İstatistikler › pil kartı).
 */
import { useEffect } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { batteryHealth, isPrimary } from "./bridge";
import { useNook } from "../store/nook";
import { pct, tt } from "./i18n";
import { playAntic } from "../hooks/useAntics";

export interface WearSample {
  at: number;
  design: number;
  full: number;
  cycles: number;
}

const WEEK = 7 * 24 * 3600_000;
/** Bu kadar haftalık örnek saklanır (yarım yıl) */
const KEEP = 26;

export const useBatteryWear = create<{ samples: WearSample[]; present: boolean }>()(
  persist(() => ({ samples: [] as WearSample[], present: false as boolean }), { name: "nook-battery-wear" }),
);

/** Pil sağlığı (%): tam dolu kapasite / tasarım kapasitesi */
export const healthOf = (s: WearSample) => Math.min(100, Math.round((s.full / s.design) * 100));

/** Ayarlar'da pil satırları yalnızca pili olan bilgisayarda (Studio penceresi istatistik almaz, ada kaydeder) */
export const useHasBattery = () => {
  const live = useNook((s) => !!s.stats?.battery);
  const seen = useBatteryWear((w) => w.present);
  return live || seen;
};

export function useBatteryCare() {
  // Sınırlar: kart çıktıktan sonra tekrar çıkması için önce geri dönmesi gerekir (5 puan pay)
  useEffect(() => {
    if (!isPrimary) return;
    let high: boolean | null = null;
    let low: boolean | null = null;
    return useNook.subscribe((s, prev) => {
      const b = s.stats?.battery;
      if (!b || b === prev.stats?.battery) return;
      if (!useBatteryWear.getState().present) useBatteryWear.setState({ present: true });
      const { batteryCare, batteryHigh, batteryLow, events } = s.settings;
      const overHigh = b.charging && b.percent >= batteryHigh;
      const underLow = !b.charging && b.percent <= batteryLow;
      // İlk ölçümde yalnızca durum öğrenilir
      if (high === null || low === null) {
        high = !overHigh;
        low = !underLow;
        return;
      }
      if (!b.charging || b.percent < batteryHigh - 5) high = true;
      if (b.charging || b.percent > batteryLow + 5) low = true;
      if (!batteryCare || !events) return;
      if (overHigh && high) {
        high = false;
        s.pushToast({ kind: "charging", title: tt("{0} oldu, fişi çekebilirsin", pct(b.percent)), detail: tt("Pil {0} ile {1} arasında daha uzun yaşar", pct(batteryLow), pct(batteryHigh)), ms: 6000 });
        playAntic("love");
      } else if (underLow && low) {
        low = false;
        s.pushToast({ kind: "battery-low", title: tt("{0}, şarja tak", pct(b.percent)), detail: tt("Pil azalıyor"), ms: 6000 });
        playAntic("surprised");
      }
    });
  }, []);

  // Haftalık pil sağlığı örneği (açılıştan bir dakika sonra, pil varsa)
  useEffect(() => {
    if (!isPrimary) return;
    const t = window.setTimeout(() => {
      if (!useNook.getState().settings.batteryCare || !useNook.getState().stats?.battery) return;
      const { samples } = useBatteryWear.getState();
      const last = samples[samples.length - 1];
      if (last && Date.now() - last.at < WEEK) return;
      void batteryHealth()
        .then((h) => h && useBatteryWear.setState({ samples: [...samples, { at: Date.now(), ...h }].slice(-KEEP) }))
        .catch(() => {});
    }, 60_000);
    return () => window.clearTimeout(t);
  }, []);
}
