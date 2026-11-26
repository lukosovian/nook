import { useEffect } from "react";
import { MISSED_AFTER_MS } from "../lib/alarm";
import { alarmNext, alarmRing, isPrimary, subscribe } from "../lib/bridge";
import { note } from "../lib/log";
import { useNook } from "../store/nook";
import { tt, locale } from "../lib/i18n";

/** Alarm sesi bu kadar çalınca (kimse dokunmazsa) susar; ada ise kapatılana kadar alarmı gösterir. */
const AUTO_STOP_MS = 3 * 60_000;

/**
 * Saniyede bir zamanı gelen alarmı arar ve çalar. Yalnızca ana adada çalışır
 * (birden fazla ekranda ada varsa ses bir kez çalsın).
 */
export function useAlarms() {
  useEffect(() => {
    if (!isPrimary) return;
    // Nook kapalıyken vakti geçen tek seferlikler: 10 dk'dan yenisi aşağıda çalar, eskisi "kaçırdın" kartı olur
    const st = useNook.getState();
    const gone = st.alarms.filter((a) => a.oneShot && a.next !== null && a.next < Date.now() - MISSED_AFTER_MS);
    st.rescheduleAlarms();
    if (gone.length) {
      const when = new Date(gone[0].next!).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      st.pushToast(
        gone.length === 1
          ? { kind: "chat", title: tt("Kaçırdın: {0}", gone[0].label || tt("Alarm")), detail: when, ms: 9000 }
          : { kind: "chat", title: tt("Kaçırdın: {0} hatırlatma", gone.length), detail: gone.map((a) => a.label || tt("Alarm")).join(", "), ms: 9000 },
      );
    }

    // Sıradaki alarmı Rust'a bildir (değiştikçe)
    let sent: number | null | undefined;
    const report = () => {
      const next = useNook.getState().alarms.reduce<number | null>((m, a) => (a.enabled && a.next !== null && (m === null || a.next < m) ? a.next : m), null);
      if (next !== sent) void alarmNext((sent = next));
    };
    report();
    const unsub = useNook.subscribe((st, prev) => st.alarms !== prev.alarms && report());

    let autoStop = 0;
    const check = () => {
      const s = useNook.getState();
      if (s.ringing) return;
      const now = Date.now();
      const due = s.alarms.find((a) => a.enabled && a.next !== null && a.next <= now);
      if (!due) return;
      // Bilgisayar uyurken kaçtıysa (Rust'taki gibi 10 dk'dan eski) saatler sonra çalmasın: haber ver, yeniden kur
      if (now - due.next! > MISSED_AFTER_MS) {
        s.fireAlarm(due.id, true);
        const at = new Date(due.next!);
        s.pushToast({ kind: "chat", title: tt("Kaçırılan alarm · {0}", at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })), detail: due.label || tt("Bilgisayar o sırada uykudaydı"), ms: 9000, force: true });
        return;
      }
      s.fireAlarm(due.id);
      s.setRinging(due);
      note(`alarm çaldı (${Math.round((now - due.next!) / 1000)} sn gecikme, ${document.visibilityState})`);
      // Sessiz alarm ya da "Sessiz" ses ayarı → yalnızca ada açılır
      void alarmRing(true, due.silent ? 0 : s.settings.alarmSound);
      window.clearTimeout(autoStop);
      // Yalnızca ses kesilir: oyundan dönünce alarm hâlâ orada olsun (tam ekranda da üstte kalır)
      autoStop = window.setTimeout(() => useNook.getState().ringing && void alarmRing(true, 0), AUTO_STOP_MS);
    };
    const t = window.setInterval(check, 1000);
    // Oyunda ada gizliyken sayfanın saati yavaşlar; vakti gelince Rust haber verir, beklemeden çal
    const off = subscribe<number>("nook://alarm-due", () => check());
    // Çalarken Esc (oyunda da): Rust genel kısayol olarak yakalar
    const offEsc = subscribe("nook://alarm-stop", () => useNook.getState().ringing && stopAlarm());

    return () => {
      window.clearInterval(t);
      off();
      offEsc();
      window.clearTimeout(autoStop);
      unsub();
    };
  }, []);
}

/** Susturur; `snoozeMin` verilirse o kadar dakika sonra tekrar çalmak üzere ertelenir. */
export function stopAlarm(snoozeMin?: number) {
  const s = useNook.getState();
  const r = s.ringing;
  s.setRinging(null);
  void alarmRing(false);
  if (r && snoozeMin) {
    const at = Date.now() + snoozeMin * 60_000;
    const d = new Date(at);
    s.addAlarm({ hour: d.getHours(), minute: d.getMinutes(), label: r.label, repeat: "once", oneShot: true, at, silent: r.silent });
  }
}
