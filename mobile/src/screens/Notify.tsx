import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { BatteryCharging, Search } from "lucide-react";
import { native, onNative } from "../lib/native";
import { tintBg, tintText, TopBar, useBackButton } from "../ui";

const PURPLE = "#9B7BFF";
const GREEN = "#3CCF6E";
const AMBER = "#F2A33A";

/** Uygulamanın gerçek simgesi (Android'den, bir kez sorulur); yoksa adının baş harfi */
const icons = new Map<string, string>();
function AppIcon({ pkg, name }: { pkg: string; name: string }) {
  const [src] = useState(() => {
    if (!icons.has(pkg)) icons.set(pkg, native?.appIcon?.(pkg) ?? "");
    return icons.get(pkg) ?? "";
  });
  if (src) return <img src={src} alt="" className="h-8 w-8 shrink-0 rounded-[10px]" />;
  let h = 0;
  for (const ch of pkg) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-[14px] font-extrabold text-black/75" style={{ background: `hsl(${h} 65% 62%)` }}>
      {name.slice(0, 1).toLocaleUpperCase("tr")}
    </span>
  );
}

interface Prefs {
  on: boolean;
  muted: string[];
  apps: Record<string, string>;
  queued: number;
  /** Android servisi bağlı (güncellemeden sonra kopabiliyor) */
  bound?: boolean;
  /** Su hatırlatması telefonda da */
  water?: boolean;
  /** PC'den: Claude onayı bildirimde, PC panosu, kilit ekranında PC müziği */
  pushClaude?: boolean;
  pushClip?: boolean;
  lockMedia?: boolean;
}

const DEMO: Prefs = { on: true, muted: ["com.instagram.android"], apps: { "com.whatsapp": "WhatsApp", "com.instagram.android": "Instagram", "com.google.android.gm": "Gmail", "org.telegram.messenger": "Telegram", "com.discord": "Discord" }, queued: 0, bound: true };

function read(): Prefs | null {
  try {
    return native ? (JSON.parse(native.notifPrefs()) as Prefs) : import.meta.env.DEV ? DEMO : null;
  } catch {
    return null;
  }
}

/** Bildirimler: telefona gelen bildirimler PC'deki Nook'a düşer (Android'in bildirim erişimi izniyle) */
export function NotifyScreen({ onBack }: { onBack: () => void }) {
  useBackButton(onBack);
  const [access, setAccess] = useState(() => native?.notifAccess() ?? !!import.meta.env.DEV);
  const [prefs, setPrefs] = useState<Prefs | null>(read);
  // Pil tasarrufu Nook'u arka planda kısıtlıyorsa bildirimler ancak uygulama açılınca topluca gider
  const [batteryFree, setBatteryFree] = useState(() => native?.batteryFree?.() ?? true);
  const autostart = native?.hasAutostart?.() ?? false;
  const [callMute, setCallMute] = useState(() => native?.callMuteAccess?.() ?? true);
  // Nook Mobil'in kendi bildirim izni (su hatırlatması)
  const [notify, setNotify] = useState(() => native?.notifyEnabled?.() ?? true);
  const [q, setQ] = useState("");

  // Ayarlardan izin verip dönünce
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return;
      setAccess(native?.notifAccess() ?? !!import.meta.env.DEV);
      setCallMute(native?.callMuteAccess?.() ?? true);
      setPrefs(read());
      setBatteryFree(native?.batteryFree?.() ?? true);
      setNotify(native?.notifyEnabled?.() ?? true);
    };
    document.addEventListener("visibilitychange", check);
    const t = window.setInterval(check, 4000);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(t);
    };
  }, []);

  // Deneme bildirimi: null bekliyor, true/false sonuç
  const [test, setTest] = useState<"busy" | "ok" | "fail" | null>(null);
  useEffect(() => onNative("notiftest", (d) => setTest(d.ok ? "ok" : "fail")), []);
  const sendTest = () => {
    setTest("busy");
    native?.testNotif();
  };

  const save = (p: Prefs) => {
    setPrefs(p);
    native?.setNotifPrefs(JSON.stringify({ on: p.on, muted: p.muted, water: p.water ?? true, pushClaude: p.pushClaude ?? true, pushClip: p.pushClip ?? true, lockMedia: p.lockMedia ?? false }));
  };

  const apps = Object.entries(prefs?.apps ?? {}).sort((a, b) => a[1].localeCompare(b[1], "tr"));
  const shownApps = q.trim() ? apps.filter(([, n]) => n.toLocaleLowerCase("tr").includes(q.trim().toLocaleLowerCase("tr"))) : apps;
  // Sağlık başlığı: dördü de tamamsa bildirimler yolda kalmaz; eksik olana dokununca düzeltme ekranı açılır
  const checks: { label: string; ok: boolean; fix?: () => void }[] = [
    { label: "Erişim", ok: access, fix: () => native?.openNotifAccess() },
    { label: "Pil", ok: batteryFree, fix: () => native?.askBatteryFree?.() },
    { label: "Bağlı", ok: access && prefs?.bound !== false, fix: () => native?.openNotifAccess() },
    { label: "İzin", ok: notify, fix: () => native?.askNotify?.() },
  ];

  return (
    <div className="safe flex min-h-screen flex-col gap-4 px-4 pb-6">
      <TopBar title="Bildirimler" nook="notify" onBack={() => history.back()} />

      <section className="grid grid-cols-4 gap-2">
        {checks.map((c) => (
          <motion.button
            key={c.label}
            whileTap={c.ok ? undefined : { scale: 0.95 }}
            disabled={c.ok}
            onClick={c.fix}
            className="flex flex-col items-center gap-1 rounded-2xl border border-edge bg-[#0e0e10] py-2.5"
            style={c.ok ? undefined : { borderColor: tintBg(AMBER, 40) }}
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-full text-[13px] font-extrabold" style={{ background: tintBg(c.ok ? GREEN : AMBER, 18), color: tintText(c.ok ? GREEN : AMBER) }}>
              {c.ok ? "✓" : "!"}
            </span>
            <span className="text-[12px] font-medium text-label-2">{c.label}</span>
          </motion.button>
        ))}
      </section>
      <p className="-mt-1 px-1 text-[12.5px] leading-snug text-label-3">Telefonun bildirimleri PC'deki Nook'ta görünür; PC kapalıyken gelenler sonra gider.</p>

      {!access && (
        <section className="rounded-3xl bg-card p-4">
          <motion.button whileTap={{ scale: 0.97 }} onClick={() => native?.openNotifAccess()} className="w-full rounded-2xl py-3.5 text-[15px] font-bold text-black" style={{ background: PURPLE }}>
            Bildirim erişimini aç
          </motion.button>
          <p className="mt-2 text-[12px] leading-snug text-label-3">Listede Nook'u bul, izin ver, geri dön.</p>
          <p className="mt-1 text-[12px] leading-snug text-label-3">Gri ve açılmıyorsa: Ayarlar › Uygulamalar › Nook Mobil › ⋮ › “Kısıtlanmış ayarlara izin ver”.</p>
        </section>
      )}

      {prefs && (
        <section className="rounded-3xl bg-card p-1.5">
          <Row
            label="Su hatırlatması"
            sub={(prefs.water ?? true) ? "Telefonda da; “İçtim” iki tarafta da kapatır" : "Yalnızca PC'de"}
            on={prefs.water ?? true}
            onChange={(water) => save({ ...prefs, water })}
          />
        </section>
      )}

      {prefs && (
        <section className="rounded-3xl bg-card p-1.5">
          <Row label="Claude onayları" sub={(prefs.pushClaude ?? true) ? "İzin ver / Reddet düğmeli bildirim" : "Kapalı"} on={prefs.pushClaude ?? true} onChange={(pushClaude) => save({ ...prefs, pushClaude })} />
          <Row label="PC panosu" sub={(prefs.pushClip ?? true) ? "PC'den gönderilen yazı “Kopyala” düğmesiyle gelir" : "Kapalı"} on={prefs.pushClip ?? true} onChange={(pushClip) => save({ ...prefs, pushClip })} />
          <Row label="Kilit ekranında PC müziği" sub={(prefs.lockMedia ?? false) ? "Oynat, sonraki ve ses tuşları PC'yi yönetir" : "Kapalı"} on={prefs.lockMedia ?? false} onChange={(lockMedia) => save({ ...prefs, lockMedia })} />
        </section>
      )}

      {access && prefs && (
        <>
          <section className="rounded-3xl bg-card p-1.5">
            <Row label="PC'ye gönder" sub={prefs.on ? "Açık" : "Kapalı"} on={prefs.on} onChange={(on) => save({ ...prefs, on })} />
          </section>
          {prefs.on && !callMute && (
            <section className="rounded-3xl bg-card p-3">
              <p className="px-1 text-[13px] leading-snug text-label-2">Zili PC'den kısmak için Rahatsız Etmeyin erişimi ver.</p>
              <motion.button whileTap={{ scale: 0.97 }} onClick={() => native?.openCallMuteAccess?.()} className="mt-2.5 w-full rounded-2xl bg-well py-3 text-[14.5px] font-semibold">
                Aramayı sessize almaya izin ver
              </motion.button>
            </section>
          )}
          {prefs.queued > 0 &&<p className="-mt-2 px-2 text-[12px] text-label-3">{prefs.queued} bildirim PC açılınca gönderilecek.</p>}
          {prefs.on && (!batteryFree || autostart) && (
            <section className="rounded-3xl p-4" style={{ background: tintBg("#FFB547", 9), border: `1px solid ${tintBg("#FFB547", 26)}` }}>
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl" style={{ background: tintBg("#FFB547", 20), color: tintText("#FFB547") }}>
                  <BatteryCharging size={20} />
                </span>
                <p className="text-[13px] leading-snug text-label-2">Pil kısıtlaması bildirimleri geciktirir; kaldır ki anında gitsin.</p>
              </div>
              {!batteryFree && (
                <motion.button whileTap={{ scale: 0.97 }} onClick={() => native?.askBatteryFree?.()} className="mt-3 w-full rounded-2xl py-3 text-[14.5px] font-bold text-black" style={{ background: "#FFB547" }}>
                  Pil kısıtlamasını kaldır
                </motion.button>
              )}
              {batteryFree && <p className="mt-2.5 px-1 text-[12.5px] font-semibold" style={{ color: tintText("#3CCF6E") }}>✓ Pil kısıtlaması yok</p>}
              {autostart && (
                <>
                  <motion.button whileTap={{ scale: 0.97 }} onClick={() => native?.openAutostart?.()} className="mt-2 w-full rounded-2xl bg-well py-3 text-[14.5px] font-semibold">
                    Otomatik başlatmayı aç
                  </motion.button>
                  <p className="mt-2 px-1 text-[12px] leading-snug text-label-3">Listede Nook Mobil'i aç. Xiaomi'de: Pil tasarrufu › Kısıtlama yok.</p>
                </>
              )}
            </section>
          )}
          <section className="rounded-3xl bg-card p-3">
            <motion.button whileTap={{ scale: 0.97 }} disabled={test === "busy"} onClick={sendTest} className="w-full rounded-2xl bg-well py-3 text-[14.5px] font-semibold">
              {test === "busy" ? "Gönderiliyor…" : "Deneme bildirimi gönder"}
            </motion.button>
            {test === "ok" && <p className="mt-2 px-1 text-[12.5px] leading-snug" style={{ color: tintText("#3CCF6E") }}>PC'ye ulaştı. Adada yoksa PC'de Bildirimler açık mı bak.</p>}
            {test === "fail" && <p className="mt-2 px-1 text-[12.5px] leading-snug" style={{ color: tintText("#FF5C5C") }}>PC'ye ulaşılamadı. PC açık mı, aynı ağda ya da Tailscale'de misin?</p>}
            {prefs.bound === false && (
              <p className="mt-2 px-1 text-[12px] leading-snug text-label-3">
                Android bildirimleri iletmiyor olabilir. Düzelmezse{" "}
                <button className="underline" onClick={() => native?.openNotifAccess()}>bildirim erişimini</button> kapatıp aç.
              </p>
            )}
          </section>

          {prefs.on && (
            <>
              <h2 className="-mb-2 px-1 text-[11px] font-medium uppercase tracking-[0.12em] text-label-3">Uygulamalar</h2>
              {apps.length === 0 ? (
                <p className="px-1 text-[13px] text-label-3">Bildirim geldikçe uygulamalar burada listelenir.</p>
              ) : (
                <section className="rounded-3xl bg-card p-1.5">
                  {apps.length > 4 && (
                    <label className="mx-1.5 mb-1 mt-1 flex items-center gap-2 rounded-2xl bg-well px-3 py-2.5">
                      <Search size={16} className="shrink-0 text-label-3" />
                      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Uygulama ara" className="min-w-0 flex-1 bg-transparent text-[14px] text-label outline-none placeholder:text-label-3" />
                    </label>
                  )}
                  {shownApps.map(([pkg, name]) => {
                    const on = !prefs.muted.includes(pkg);
                    return (
                      <Row
                        key={pkg}
                        icon={<AppIcon pkg={pkg} name={name} />}
                        label={name}
                        sub={on ? "PC'ye gider" : "Gönderilmiyor"}
                        on={on}
                        onChange={(v) => save({ ...prefs, muted: v ? prefs.muted.filter((m) => m !== pkg) : [...prefs.muted, pkg] })}
                      />
                    );
                  })}
                </section>
              )}
            </>
          )}
          <p className="px-1 text-[11.5px] leading-snug text-label-3">Müzik, indirme gibi süren bildirimler gönderilmez.</p>
        </>
      )}
    </div>
  );
}

function Row({ icon, label, sub, on, onChange }: { icon?: React.ReactNode; label: string; sub: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button onClick={() => onChange(!on)} className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left active:bg-well">
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14.5px] font-medium">{label}</span>
        <span className="block text-[12px] text-label-3">{sub}</span>
      </span>
      <span className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? "" : "bg-well-hi"}`} style={on ? { background: PURPLE } : undefined}>
        <motion.span layout className={`absolute top-1 h-5 w-5 rounded-full bg-white ${on ? "right-1" : "left-1"}`} />
      </span>
    </button>
  );
}
