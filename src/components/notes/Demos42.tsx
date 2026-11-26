/**
 * Yama notu demoları: takvimde gün adları, aramada gruplar ve "Nook'a sor", bildirim saatleri, alarm çipinde gün,
 * kronometre turları ve Pomodoro hapları, şarkı sözü kaydırma çubuğu, "Yarın akşam", klavyeyle açılır menü,
 * Studio'da değişen ayarlar, sohbet kartı çipi, bugün kartlarında mini grafik, Studio kısayolları.
 */
import { motion } from "motion/react";
import { BellOff, Calculator, Coffee, RotateCcw, Search, Sparkles } from "lucide-react";
import { ACCENT, MiniNook, tintBg, tintText } from "../ui/primitives";
import { tt } from "../../lib/i18n";
import { Fit, Stage, useTick } from "./Demos6";

const Box = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <div className={`absolute rounded-[12px] bg-white/[0.04] ${className}`}>{children}</div>
);

function CalWeekdaysDemo() {
  const n = useTick(1600);
  const names = [tt("Pzt"), tt("Sal"), tt("Çar"), tt("Per"), tt("Cum"), tt("Cmt"), tt("Paz")];
  const today = 3;
  const old = n % 2 === 0;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[12px] top-[12px] h-[72px] p-[8px]">
          <div className="grid grid-cols-7 text-center text-[8px]">
            {names.map((d, i) => (
              <motion.span key={i + String(old)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="rounded-[4px] py-[2px]" style={{ background: i > 4 ? tintBg(ACCENT.blue, 8) : undefined, color: i === today ? tintText(ACCENT.blue) : "var(--color-label-3)", fontWeight: i === today ? 800 : 500 }}>
                {old ? ["P", "S", "Ç", "P", "C", "C", "P"][i] : d}
              </motion.span>
            ))}
          </div>
          <div className="mt-[6px] grid grid-cols-7 text-center text-[9px] text-label-2">
            {[24, 25, 26, 27, 28, 29, 30].map((d, i) => (
              <span key={d} className="rounded-[5px] py-[2px]" style={{ background: i === today ? ACCENT.blue : i > 4 ? tintBg(ACCENT.blue, 6) : undefined, color: i === today ? "#fff" : undefined }}>
                {d}
              </span>
            ))}
          </div>
        </Box>
      </Fit>
    </Stage>
  );
}

function SearchGroupsDemo() {
  const n = useTick(1700);
  const empty = n % 2 === 1;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[12px] right-[12px] top-[8px] flex h-[20px] items-center gap-[5px] rounded-full bg-white/[0.07] px-[8px]">
          <Search size={9} className="text-label-3" />
          <span className="text-[9px] text-label">{empty ? tt("dişçi ne zaman") : "12*4"}</span>
        </div>
        {empty ? (
          <motion.div key="e" className="absolute inset-x-0 top-[34px] flex flex-col items-center gap-[4px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <MiniNook color={ACCENT.purple} size={18} eyes="closed" />
            <span className="text-[8.5px] text-label-3">{tt("\"{0}\" bulunamadı", tt("dişçi ne zaman"))}</span>
            <span className="rounded-full px-[8px] py-[2px] text-[8.5px] font-semibold" style={{ background: tintBg(ACCENT.purple, 18), color: tintText(ACCENT.purple) }}>
              {tt("Nook'a sor")} ↵
            </span>
          </motion.div>
        ) : (
          <motion.div key="r" className="absolute inset-x-[12px] top-[34px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <p className="text-[7.5px] font-semibold uppercase tracking-wide text-label-3">{tt("Hesap")}</p>
            <p className="mt-[2px] flex items-center gap-[5px] rounded-full px-[4px] py-[2px] text-[9px] text-label" style={{ background: tintBg(ACCENT.blue, 14) }}>
              <MiniNook color={ACCENT.blue} size={12} icon={Calculator} /> 48
            </p>
            <p className="mt-[5px] text-[7.5px] font-semibold uppercase tracking-wide text-label-3">{tt("Sor ve ara")}</p>
            <p className="mt-[2px] px-[4px] text-[8.5px] text-label-2">{tt("Nook'a sor")}: 12*4</p>
          </motion.div>
        )}
      </Fit>
    </Stage>
  );
}

function NotifTimesDemo() {
  const rows: [string, string, string, string][] = [
    [tt("Bugün"), "Discord", tt("12 dk"), "#5865f2"],
    [tt("Dün"), "WhatsApp", tt("dün 23:10"), "#25d366"],
    [tt("Bu hafta"), "Gmail", tt("Sal 14:02"), "#ea4335"],
  ];
  const n = useTick(900);
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[12px] top-[6px] h-[84px] px-[8px] py-[4px]">
          {rows.map(([g, app, t, c], i) => (
            <motion.div key={g} animate={{ opacity: n % 4 >= i ? 1 : 0.25 }}>
              <p className="text-[7px] font-semibold uppercase tracking-wide text-label-3">{g}</p>
              <p className="flex items-center justify-between text-[8.5px] text-label-2">
                <span className="flex items-center gap-[4px]">
                  <MiniNook color={c} size={10} />
                  {app}
                </span>
                <span className="text-label-3">{t}</span>
              </p>
            </motion.div>
          ))}
        </Box>
      </Fit>
    </Stage>
  );
}

function AlarmDayDemo() {
  const n = useTick(1500);
  const labels = ["07:00", tt("Yarın 07:00"), tt("Cum 07:00")];
  const l = labels[n % 3];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-1/2 top-[30px] flex h-[28px] -translate-x-1/2 items-center gap-[6px] rounded-full bg-black px-[10px]">
          <MiniNook color="#ffffff" size={14} />
          <motion.span key={l} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} className="rounded-full px-[7px] py-[1px] text-[9px] font-semibold" style={{ background: tintBg(ACCENT.yellow, 18), color: tintText(ACCENT.yellow) }}>
            🔔 {l}
          </motion.span>
          <span className="flex items-center gap-[3px] text-[8.5px] text-label-3 line-through opacity-50">
            <BellOff size={8} /> 08:30
          </span>
        </div>
      </Fit>
    </Stage>
  );
}

function FocusLapsDemo() {
  const n = useTick(1100);
  const cur = n % 4;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="left-[12px] top-[8px] h-[80px] w-[110px] p-[6px]">
          <p className="flex justify-between text-[7.5px] font-semibold uppercase text-label-3">
            {tt("Turlar")} <span className="rounded-full bg-white/10 px-[4px] text-label-2">3</span>
          </p>
          {[
            ["3", "1:02,4", ""],
            ["2", "0:58,1", "g"],
            ["1", "1:11,9", "r"],
          ].map(([i, t, k]) => (
            <p key={i} className="mt-[3px] flex items-center justify-between text-[8px] text-label-2">
              {tt("Tur {0}", i)} {t}
              {k && (
                <span className="rounded-full px-[4px] text-[7px]" style={{ background: tintBg(k === "g" ? ACCENT.green : ACCENT.red, 16), color: tintText(k === "g" ? ACCENT.green : ACCENT.red) }}>
                  {k === "g" ? tt("en hızlı") : tt("en yavaş")}
                </span>
              )}
            </p>
          ))}
        </Box>
        <Box className="right-[12px] top-[8px] flex h-[80px] w-[100px] flex-col items-center justify-center gap-[6px]">
          <b className="font-round text-[20px] font-extrabold leading-none text-label">18:42</b>
          <div className="flex items-center gap-[3px]">
            {[0, 1, 2].map((i) => (
              <motion.i key={i} className="h-[7px] w-[13px] rounded-full" animate={{ opacity: i === cur ? [1, 0.5, 1] : 1 }} transition={{ repeat: Infinity, duration: 1.2 }} style={{ background: i <= cur ? ACCENT.red : "rgba(255,255,255,.12)" }} />
            ))}
            <Coffee size={9} color={cur === 3 ? tintText(ACCENT.red) : "rgba(255,255,255,.3)"} />
            <span className="ml-[2px] text-[8px] text-label-3">{Math.min(cur + 1, 4)}/4</span>
          </div>
        </Box>
      </Fit>
    </Stage>
  );
}

function LyricsBarDemo() {
  const n = useTick(1300);
  const hover = n % 3 !== 0;
  const flash = n % 3 === 2;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[12px] top-[6px] h-[84px] px-[10px] py-[8px]">
          <p className="text-[8.5px] text-label-3">{tt("Ve gece uzun")}</p>
          <p className="text-[10px] font-semibold text-label">{tt("bir şarkı gibi")}</p>
          <p className="text-[8.5px] text-label-3">{tt("sonsuz akar")}</p>
          <motion.div animate={{ opacity: hover ? 1 : 0, y: hover ? 0 : 4 }} className="absolute inset-x-[6px] bottom-[6px] flex h-[16px] items-center justify-between rounded-full px-[7px] text-[7.5px]" style={{ background: tintBg(ACCENT.pink, 16), color: tintText(ACCENT.pink) }}>
            <span>‹ −0,5 {tt("sn")}</span>
            <b>{flash ? tt("kaydırıldı") : tt("Sözler · senkron")}</b>
            <span>+0,5 {tt("sn")} ›</span>
          </motion.div>
        </Box>
      </Fit>
    </Stage>
  );
}

function RemindEveDemo() {
  const n = useTick(1600);
  const late = n % 2 === 1;
  const cells = [tt("15 dk"), tt("1 saat"), tt("Yarın sabah"), late ? tt("Yarın akşam") : tt("Bu akşam"), tt("Hafta sonu"), tt("Seç…")];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <span className="absolute right-[12px] top-[6px] text-[8.5px] text-label-3">{late ? "21:10" : "17:40"}</span>
        <div className="absolute inset-x-[12px] top-[22px] grid grid-cols-3 gap-[4px]">
          {cells.map((c, i) => (
            <motion.span key={c} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="rounded-full py-[4px] text-center text-[8.5px]" style={{ background: i === 3 ? tintBg(ACCENT.orange, 18) : "rgba(255,255,255,.06)", color: i === 3 ? tintText(ACCENT.orange) : "var(--color-label-2)" }}>
              {c}
            </motion.span>
          ))}
        </div>
      </Fit>
    </Stage>
  );
}

function DropKeysDemo() {
  const n = useTick(700);
  const sel = n % 3;
  const opts = [tt("Az"), tt("Orta"), tt("Çok")];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <span className="absolute left-[30px] top-[10px] rounded-full bg-white/[0.07] px-[8px] py-[2px] text-[9px] text-label-2">{opts[sel]} ▾</span>
        <div className="absolute left-[30px] top-[30px] w-[90px] rounded-[9px] bg-[#161618] p-[3px]">
          {opts.map((o, i) => (
            <p key={o} className="rounded-[6px] px-[6px] text-[8.5px] leading-[15px] text-label-2" style={{ background: i === sel ? tintBg(ACCENT.purple, 10) : undefined, boxShadow: i === sel ? `inset 0 0 0 1px ${tintBg(ACCENT.purple, 45)}` : undefined }}>
              {o}
            </p>
          ))}
          <p className="mt-[2px] border-t border-white/[0.06] px-[6px] text-[7px] leading-[12px] text-label-3">↑↓ {tt("seç")} · Enter</p>
        </div>
        <span className="absolute left-[140px] top-[44px] rounded-[5px] border border-white/20 bg-white/10 px-[6px] py-[1px] text-[9px] font-semibold text-label">↓</span>
      </Fit>
    </Stage>
  );
}

function ChangedSettingsDemo() {
  const n = useTick(1400);
  const reset = n % 3 === 2;
  const rows: [string, string, boolean][] = [
    [tt("Ada boyutu"), tt("Orta"), false],
    [tt("Ses efektleri"), reset ? tt("Açık") : tt("Kapalı"), !reset],
    [tt("Uyku süresi"), tt("15 dk"), true],
  ];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[12px] top-[8px] h-[80px] px-[10px] py-[6px]">
          {rows.map(([a, b, c], i) => (
            <div key={a} className="flex items-center justify-between border-b border-white/[0.05] py-[4px] text-[8.5px]">
              <span className="flex items-center gap-[5px] text-label-2">
                <motion.i className="h-[5px] w-[5px] rounded-full" animate={{ opacity: c ? 1 : 0 }} style={{ background: ACCENT.purple }} />
                {a}
              </span>
              <span className="flex items-center gap-[5px] text-label-3">
                {b}
                {i === 1 && c && <RotateCcw size={8} color={tintText(ACCENT.purple)} />}
              </span>
            </div>
          ))}
          <p className="mt-[4px] text-[7.5px] text-label-3">
            {tt("Ayarlar")} · <b style={{ color: tintText(ACCENT.purple) }}>{tt("{0} değişti", reset ? 1 : 2)}</b>
          </p>
        </Box>
      </Fit>
    </Stage>
  );
}

function ChatChipDemo() {
  const n = useTick(1200);
  const st = n % 3; // 0 deneniyor · 1 bağlı · 2 hata
  const c = [ACCENT.yellow, ACCENT.green, ACCENT.red][st];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Box className="inset-x-[12px] top-[14px] h-[64px] px-[10px] py-[8px]">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-[5px] text-[9.5px] font-semibold text-label">
              <MiniNook color={ACCENT.purple} size={14} />
              {tt("Sohbet")}
            </span>
            <span className="flex items-center gap-[4px] rounded-full bg-white/[0.07] px-[7px] py-[2px] text-[8px] text-label-2">
              <motion.i className="h-[5px] w-[5px] rounded-full" animate={{ background: c }} />
              Claude Opus 5.5
            </span>
          </div>
          <p className="mt-[8px] text-[8px] text-label-3">{[tt("Bağlantı deneniyor…"), tt("Bağlı"), tt("Bağlanamadı")][st]}</p>
        </Box>
      </Fit>
    </Stage>
  );
}

function TodaySparkDemo() {
  const n = useTick(1500);
  const up = n % 2 === 0;
  const Card = ({ label, value, chip, good, series }: { label: string; value: string; chip: string; good: boolean | null; series: number[] }) => (
    <Box className="top-[10px] h-[76px] w-[100px] p-[7px]">
      <p className="text-[7.5px] font-semibold uppercase text-label-3">{label}</p>
      <b className="font-round text-[13px] font-extrabold text-label">{value}</b>
      <div className="my-[3px] flex h-[14px] items-end gap-[2px]">
        {series.map((h, i) => (
          <motion.i key={i} className="w-[5px] rounded-[2px]" animate={{ height: h * 2 }} style={{ background: i === 6 ? ACCENT.teal : "rgba(255,255,255,.18)" }} />
        ))}
      </div>
      <span className="rounded-full px-[5px] py-[1px] text-[7.5px]" style={{ background: good === null ? "rgba(255,255,255,.08)" : tintBg(good ? ACCENT.green : ACCENT.red, 16), color: good === null ? "var(--color-label-2)" : tintText(good ? ACCENT.green : ACCENT.red) }}>
        {chip}
      </span>
    </Box>
  );
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[12px] top-0 h-full w-[100px]">
          <Card label={tt("Ekran")} value={tt("6 sa")} chip={tt("+40 dk dünden")} good={null} series={[5, 7, 4, 6, 5, 6, 7]} />
        </div>
        <div className="absolute left-[126px] top-0 h-full w-[100px]">
          <Card label={tt("Su")} value={up ? "6" : "4"} chip={up ? tt("+1 dünden") : tt("−1 dünden")} good={up} series={[4, 6, 5, 3, 6, 5, up ? 6 : 4]} />
        </div>
      </Fit>
    </Stage>
  );
}

function StudioKeysDemo() {
  const n = useTick(1200);
  const step = n % 3;
  const keys = ["Ctrl+K", "Ctrl+2", "Alt+←"][step];
  const crumb = [tt("Ana sayfa"), `${tt("Ayarlar")} / ${tt("Bildirimler")}`, tt("Ana sayfa")][step];
  return (
    <Stage>
      <Fit w={240} h={96}>
        <p className="absolute left-[12px] top-[8px] text-[9px] text-label-2">
          Nook Studio <span className="text-label-3">/ {crumb}</span>
        </p>
        <div className="absolute left-[12px] right-[12px] top-[28px] flex h-[22px] items-center gap-[5px] rounded-full px-[9px]" style={{ background: step === 0 ? tintBg(ACCENT.purple, 14) : "rgba(255,255,255,.06)", boxShadow: step === 0 ? `inset 0 0 0 1px ${tintBg(ACCENT.purple, 45)}` : undefined }}>
          <Sparkles size={9} className="text-label-3" />
          <span className="text-[8.5px] text-label-3">{tt("Ara ya da sor…")}</span>
          <span className="ml-auto text-[7.5px] text-label-3">Ctrl+K</span>
        </div>
        <motion.span key={keys} initial={{ scale: 0.7 }} animate={{ scale: 1 }} className="absolute bottom-[12px] left-1/2 -translate-x-1/2 rounded-[5px] border border-white/20 bg-white/10 px-[7px] py-[1px] text-[9px] font-semibold text-label">
          {keys}
        </motion.span>
      </Fit>
    </Stage>
  );
}

export const DEMOS42 = {
  calweekdays: CalWeekdaysDemo,
  searchgroups: SearchGroupsDemo,
  notiftimes: NotifTimesDemo,
  alarmday: AlarmDayDemo,
  focuslaps: FocusLapsDemo,
  lyricsbar: LyricsBarDemo,
  remindeve: RemindEveDemo,
  dropkeys: DropKeysDemo,
  changedsettings: ChangedSettingsDemo,
  chatchip: ChatChipDemo,
  todayspark: TodaySparkDemo,
  studiokeys: StudioKeysDemo,
};
