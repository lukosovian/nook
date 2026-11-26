/**
 * Yama notu demoları (0.3.15 yeni özellikler): ekrandan yazı kopyalama, pencere düzenleri, aramada eylem
 * komutları, internet kesildi kapsülü, toplantıya Katıl, sohbetten hatırlatıcı, panodan hatırlatıcı, yeni
 * otomasyon tetikleyicileri, haftalık günlük, pil bakımı.
 */
import { motion } from "motion/react";
import { BatteryCharging, BellPlus, BookOpen, CalendarClock, CloudRain, Copy, LayoutGrid, Search, Target, Video, WifiOff, Zap } from "lucide-react";
import { ACCENT, MiniNook, tintBg, tintText } from "../ui/primitives";
import { pct, tt } from "../../lib/i18n";
import { Fit, Stage, useTick } from "./Demos6";

const Box = ({ children, className = "", style }: { children: React.ReactNode; className?: string; style?: React.CSSProperties }) => (
  <div className={`absolute rounded-[12px] bg-white/[0.04] ${className}`} style={style}>
    {children}
  </div>
);

/** Kapalı ada: siyah hap, solda mini Nook */
const Pill = ({ children, color = "#ffffff" }: { children: React.ReactNode; color?: string }) => (
  <div className="absolute left-1/2 top-[10px] flex h-[26px] -translate-x-1/2 items-center gap-[6px] whitespace-nowrap rounded-full bg-black px-[10px]">
    <MiniNook color={color} size={13} />
    {children}
  </div>
);

function OcrCopyDemo() {
  const n = useTick(1300) % 4;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[12px] top-[10px] h-[54px] px-[10px] py-[8px]">
          <p className="text-[8.5px] leading-[13px] text-label-3">{tt("Fatura no:")}</p>
          <p className="text-[10px] font-semibold text-label-2">TR-2026-48113</p>
          <p className="text-[8.5px] leading-[13px] text-label-3">{tt("Son ödeme 12 Aralık")}</p>
        </Box>
        <motion.div
          className="absolute rounded-[3px] border border-dashed"
          style={{ borderColor: ACCENT.blue, background: tintBg(ACCENT.blue, 10), left: 18, top: 26 }}
          animate={{ width: n === 0 ? 0 : 112, height: n === 0 ? 0 : 18, opacity: n === 3 ? 0 : 1 }}
          transition={{ duration: 0.5 }}
        />
        <motion.span
          className="absolute bottom-[8px] left-1/2 flex -translate-x-1/2 items-center gap-[4px] rounded-full px-[8px] py-[2px] text-[8.5px] font-semibold"
          style={{ background: tintBg(ACCENT.green, 18), color: tintText(ACCENT.green) }}
          animate={{ opacity: n >= 2 ? 1 : 0, y: n >= 2 ? 0 : 4 }}
        >
          <Copy size={8} /> {tt("Yazı kopyalandı")} · Ctrl+Alt+T
        </motion.span>
      </Fit>
    </Stage>
  );
}

function WinLayoutsDemo() {
  const n = useTick(1500) % 2;
  const work = [
    { l: 14, t: 14, w: 100, h: 64 },
    { l: 118, t: 14, w: 52, h: 30 },
    { l: 118, t: 48, w: 52, h: 30 },
  ];
  const mess = [
    { l: 40, t: 30, w: 70, h: 40 },
    { l: 70, t: 18, w: 60, h: 36 },
    { l: 30, t: 44, w: 50, h: 30 },
  ];
  const at = n ? work : mess;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="left-[8px] top-[4px] h-[88px] w-[176px]">
          {at.map((r, i) => (
            <motion.div key={i} className="absolute rounded-[5px] border border-white/10" style={{ background: [tintBg(ACCENT.blue, 22), tintBg(ACCENT.purple, 22), tintBg(ACCENT.green, 22)][i] }} animate={{ left: r.l - 8, top: r.t - 4, width: r.w, height: r.h }} transition={{ type: "spring", stiffness: 160, damping: 20 }} />
          ))}
        </Box>
        <div className="absolute right-[8px] top-[14px] flex w-[48px] flex-col gap-[4px]">
          {[tt("İş"), tt("Oyun")].map((x, i) => (
            <span key={x} className="flex items-center gap-[3px] rounded-[6px] px-[5px] py-[3px] text-[8.5px] font-semibold" style={{ background: i === 0 && n ? tintBg(ACCENT.blue, 20) : "rgba(255,255,255,.05)", color: i === 0 && n ? tintText(ACCENT.blue) : "var(--color-label-3)" }}>
              <LayoutGrid size={8} /> {x}
            </span>
          ))}
        </div>
      </Fit>
    </Stage>
  );
}

function SearchCmdsDemo() {
  const cmds = [
    [tt("wifi kapat"), tt("Wi-Fi kapat")],
    [tt("parlaklık 40"), tt("Parlaklık %{0}", 40)],
    [tt("30 dk sonra kapat"), tt("{0} dk sonra kapat", 30)],
    [tt("kilitle"), tt("Bilgisayarı kilitle")],
  ];
  const [q, title] = cmds[useTick(1500) % cmds.length];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[12px] right-[12px] top-[12px] flex h-[22px] items-center gap-[5px] rounded-full bg-white/[0.07] px-[8px]">
          <Search size={9} className="text-label-3" />
          <motion.span key={q} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="text-[9.5px] text-label">
            {q}
          </motion.span>
        </div>
        <p className="absolute left-[14px] top-[42px] text-[7.5px] font-semibold uppercase tracking-wide text-label-3">{tt("Eylem")}</p>
        <motion.div key={title} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} className="absolute left-[12px] right-[12px] top-[54px] flex items-center gap-[6px] rounded-[9px] px-[6px] py-[4px]" style={{ background: tintBg(ACCENT.green, 14) }}>
          <MiniNook color={ACCENT.green} size={14} icon={Zap} />
          <span className="text-[9.5px] font-semibold text-label">{title}</span>
          <span className="ml-auto text-[8px] text-label-3">{tt("Enter ile uygula")}</span>
        </motion.div>
      </Fit>
    </Stage>
  );
}

function NetDropDemo() {
  const n = useTick(1100) % 5;
  const back = n === 4;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Pill color={back ? ACCENT.green : "#ffffff"}>
          {back ? (
            <span className="text-[9px] font-semibold" style={{ color: tintText(ACCENT.green) }}>
              {tt("Bağlantı geldi")}
            </span>
          ) : (
            <span className="flex items-center gap-[4px] text-[9px] font-semibold" style={{ color: tintText(ACCENT.orange) }}>
              <WifiOff size={9} /> {tt("Bağlantı yok")} <span className="text-label-3">{tt("{0} dk", n + 1)}</span>
            </span>
          )}
        </Pill>
        <motion.div className="absolute inset-x-[40px] top-[46px] rounded-[10px] bg-white/[0.05] px-[8px] py-[5px]" animate={{ opacity: back ? 1 : 0, y: back ? 0 : -6 }}>
          <p className="text-[9px] font-semibold text-label">{tt("İnternet geri geldi")}</p>
          <p className="text-[8px] text-label-3">{tt("{0} kesikti · ping {1} ms", tt("{0} dk", 4), 18)}</p>
        </motion.div>
      </Fit>
    </Stage>
  );
}

function MeetJoinDemo() {
  const n = useTick(1400) % 3;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[30px] top-[16px] h-[62px] px-[10px] py-[8px]">
          <p className="flex items-center gap-[5px] text-[9.5px] font-semibold text-label">
            <CalendarClock size={10} style={{ color: ACCENT.blue }} /> {tt("Haftalık plan")}
          </p>
          <p className="mt-[2px] text-[8.5px] text-label-3">{tt("Toplantı başlıyor · {0}", "10:00")}</p>
          <motion.span
            className="mt-[6px] inline-flex items-center gap-[4px] rounded-full px-[9px] py-[2px] text-[9px] font-semibold"
            style={{ background: n === 2 ? ACCENT.green : tintBg(ACCENT.green, 20), color: n === 2 ? "#000" : tintText(ACCENT.green) }}
            animate={{ scale: n === 1 ? 1.08 : 1 }}
          >
            <Video size={9} /> {tt("Katıl")}
          </motion.span>
        </Box>
      </Fit>
    </Stage>
  );
}

function AiReminderDemo() {
  const n = useTick(1500) % 3;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <motion.div className="absolute right-[14px] top-[10px] max-w-[160px] rounded-[10px] rounded-br-[3px] px-[8px] py-[4px] text-[9px] text-label" style={{ background: tintBg(ACCENT.blue, 22) }} animate={{ opacity: n >= 0 ? 1 : 0 }}>
          {tt("12 Aralık faturayı hatırlat")}
        </motion.div>
        <motion.div className="absolute left-[14px] top-[40px] flex items-center gap-[5px]" animate={{ opacity: n >= 1 ? 1 : 0, y: n >= 1 ? 0 : 4 }}>
          <MiniNook color={ACCENT.purple} size={16} eyes="happy" />
          <span className="rounded-full px-[8px] py-[2px] text-[8.5px] font-semibold" style={{ background: tintBg(ACCENT.yellow, 18), color: tintText(ACCENT.yellow) }}>
            🔔 {tt("Hatırlatıcı · Cum 12 Ara 09:00")}
          </span>
        </motion.div>
        <motion.p className="absolute left-[14px] top-[66px] text-[8.5px] text-label-3" animate={{ opacity: n === 2 ? 1 : 0 }}>
          {tt("\"her salı 10:00 ders\" de olur")}
        </motion.p>
      </Fit>
    </Stage>
  );
}

function ClipRemindDemo() {
  const n = useTick(1400) % 3;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="left-[40px] top-[16px] h-[60px] w-[160px] px-[9px] py-[7px]" style={{ background: n === 2 ? tintBg(ACCENT.green, 10) : undefined }}>
          <span className="rounded-[5px] px-[5px] py-[1px] text-[7.5px] font-bold" style={{ background: tintBg(ACCENT.blue, 20), color: tintText(ACCENT.blue) }}>
            {tt("Metin")}
          </span>
          <p className="mt-[4px] text-[9.5px] text-label">{tt("Yarın 14:00 dişçi")}</p>
          <p className="mt-[2px] text-[8px] text-label-3">WhatsApp</p>
        </Box>
        <motion.span
          className="absolute right-[44px] top-[20px] flex h-[16px] items-center gap-[3px] rounded-full bg-black/60 px-[6px] text-[8px] font-semibold"
          style={{ color: n === 2 ? tintText(ACCENT.green) : "var(--color-label)" }}
          animate={{ scale: n === 1 ? 1.12 : 1 }}
        >
          <BellPlus size={8} /> {n === 2 ? tt("Hatırlatıcı kuruldu") : tt("Yarın {0}", "14:00")}
        </motion.span>
      </Fit>
    </Stage>
  );
}

function AutoTriggersDemo() {
  const list = [
    { icon: Target, label: tt("Odak başlayınca"), color: "#f0545c" },
    { icon: CalendarClock, label: tt("Etkinlik başlayınca"), color: "#3d8bff" },
    { icon: CloudRain, label: tt("Yağmur ihtimali {0} üstündeyse", pct(60)), color: "#5ac8fa" },
  ];
  const n = useTick(1300) % list.length;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute inset-x-[24px] top-[10px] flex flex-col gap-[5px]">
          {list.map((t, i) => {
            const Icon = t.icon;
            return (
              <motion.div key={t.label} className="flex items-center gap-[6px] rounded-[9px] border px-[6px] py-[3px]" animate={{ background: i === n ? tintBg(t.color, 16) : "rgba(255,255,255,.03)", borderColor: i === n ? tintBg(t.color, 45) : "rgba(255,255,255,.05)" }}>
                <span className="flex h-[16px] w-[16px] items-center justify-center rounded-[5px]" style={{ background: tintBg(t.color, 20), color: tintText(t.color) }}>
                  <Icon size={9} />
                </span>
                <span className="text-[9px] font-medium text-label">{t.label}</span>
              </motion.div>
            );
          })}
        </div>
      </Fit>
    </Stage>
  );
}

function WeekDiaryDemo() {
  const n = useTick(1600) % 2;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[20px] top-[10px] h-[76px] px-[10px] py-[8px]">
          <p className="flex items-center gap-[5px] text-[9.5px] font-semibold text-label">
            <BookOpen size={10} style={{ color: ACCENT.orange }} /> {tt("Haftanın günlüğü")}
            <span className="ml-auto rounded-full px-[6px] py-[1px] text-[7.5px] font-semibold" style={{ background: tintBg(n ? ACCENT.orange : ACCENT.blue, 18), color: tintText(n ? ACCENT.orange : ACCENT.blue) }}>
              {n ? "Claude" : "Gemini"}
            </span>
          </p>
          <motion.p key={n} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-[4px] text-[8.5px] leading-[12px] text-label-2">
            {tt("Bu hafta 9 saat odaklandın, 41 bardak su içtin. Cuma gecesi oyun uzadı; ben de saymadım gibi yaptım.")}
          </motion.p>
        </Box>
      </Fit>
    </Stage>
  );
}

function BatteryCareDemo() {
  const n = useTick(1500) % 2;
  const high = n === 0;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Pill color={high ? ACCENT.green : ACCENT.orange}>
          <span className="flex items-center gap-[4px] text-[9px] font-semibold" style={{ color: tintText(high ? ACCENT.green : ACCENT.orange) }}>
            <BatteryCharging size={10} /> {high ? tt("{0} oldu, fişi çekebilirsin", pct(80)) : tt("{0}, şarja tak", pct(20))}
          </span>
        </Pill>
        <Box className="inset-x-[40px] top-[44px] h-[42px] px-[8px] py-[5px]">
          <p className="text-[8px] text-label-3">{tt("Pil sağlığı {0}", pct(92))}</p>
          <svg viewBox="0 0 140 20" className="mt-[2px] h-[18px] w-full">
            <polyline points="0,4 23,5 46,5 70,6 93,7 116,7 140,8" fill="none" stroke={ACCENT.green} strokeWidth="2" strokeLinecap="round" />
          </svg>
        </Box>
      </Fit>
    </Stage>
  );
}

/** Telefon: bildirim çekmecesinde kutucuklar, altında Claude onay bildirimi */
function Mobile0315Demo() {
  const n = useTick(1300) % 4;
  const tiles = [tt("Kilitle"), tt("Kalkan"), tt("PC'yi aç"), tt("Mikrofon")];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-1/2 top-[4px] h-[88px] w-[120px] -translate-x-1/2 overflow-hidden rounded-[14px] border border-white/10 bg-black px-[6px] py-[6px]">
          <div className="grid grid-cols-4 gap-[3px]">
            {tiles.map((t, i) => (
              <motion.span key={t} className="flex h-[18px] items-center justify-center rounded-[6px] text-[5.5px] font-semibold" animate={{ background: n === i ? tintBg(ACCENT.blue, 45) : "rgba(255,255,255,.08)", color: n === i ? "#fff" : "var(--color-label-3)" }}>
                {t}
              </motion.span>
            ))}
          </div>
          <div className="mt-[5px] rounded-[8px] bg-white/[0.07] px-[5px] py-[4px]">
            <p className="flex items-center gap-[3px] text-[6.5px] font-semibold text-label">
              <MiniNook color="#d97757" size={8} /> {tt("Claude izin istiyor · Bash")}
            </p>
            <p className="mt-[1px] truncate text-[6px] text-label-3">npm run build</p>
            <div className="mt-[3px] flex gap-[3px]">
              <span className="rounded-full px-[5px] py-[1px] text-[6px] font-semibold" style={{ background: tintBg(ACCENT.green, 25), color: tintText(ACCENT.green) }}>
                {tt("İzin ver")}
              </span>
              <span className="rounded-full bg-white/10 px-[5px] py-[1px] text-[6px] font-semibold text-label-2">{tt("Reddet")}</span>
            </div>
          </div>
          <div className="mt-[4px] flex items-center gap-[3px] rounded-[8px] bg-white/[0.07] px-[5px] py-[3px] text-[6px] text-label-2">
            <Copy size={6} /> {tt("PC'den kopyalandı")}
            <span className="ml-auto font-semibold" style={{ color: tintText(ACCENT.blue) }}>
              {tt("Kopyala")}
            </span>
          </div>
        </div>
      </Fit>
    </Stage>
  );
}

export const DEMOS43 = {
  mobile0315: Mobile0315Demo,
  ocrcopy: OcrCopyDemo,
  winlayouts: WinLayoutsDemo,
  searchcmds: SearchCmdsDemo,
  netdrop: NetDropDemo,
  meetjoin: MeetJoinDemo,
  aireminder: AiReminderDemo,
  clipremind: ClipRemindDemo,
  autotriggers: AutoTriggersDemo,
  weekdiary: WeekDiaryDemo,
  batterycare: BatteryCareDemo,
};
