/**
 * Yama notu demoları: hatırlatıcıda Türkçe ekler, hızlı aramada binlik ayırıcı ve görünür seçim,
 * uykudan dönüşte zamanlayıcılar, tam ekranda Esc ve alarm okları, Claude'u durdurmak.
 */
import { motion } from "motion/react";
import { Bell, Calculator, ChevronDown, ChevronUp, CornerDownLeft, Moon, Power, Search, Square, Sun, Timer } from "lucide-react";
import { ACCENT, MiniNook, tintBg, tintText } from "../ui/primitives";
import { tt } from "../../lib/i18n";
import { Fit, Stage, useTick } from "./Demos6";

/** Yazılan cümle → altında anlaşılan an (ekli saatler de) */
function RemindSuffixDemo() {
  const n = useTick(1800);
  const rows = [
    { text: tt("yarın 14:30'da toplantı"), when: tt("Yarın 14:30"), title: tt("toplantı") },
    { text: tt("sabah 7'de koşu"), when: tt("Yarın 07:00"), title: tt("koşu") },
    { text: tt("akşam 8'de film"), when: tt("Bugün 20:00"), title: tt("film") },
  ];
  const r = rows[n % rows.length];
  const c = ACCENT.orange;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[14px] right-[14px] top-[12px] flex h-[26px] items-center gap-[6px] rounded-full bg-white/[0.07] px-[10px]">
          <Bell size={11} color={tintText(c)} />
          <motion.span key={r.text} className="text-[10px] text-label" initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }}>
            {r.text}
          </motion.span>
        </div>
        <motion.div
          key={r.when}
          className="absolute left-[14px] top-[50px] flex items-center gap-[6px]"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0, transition: { delay: 0.35 } }}
        >
          <span className="rounded-full px-[8px] py-[3px] text-[9px] font-semibold" style={{ background: tintBg(c, 18), color: tintText(c) }}>
            {r.when}
          </span>
          <span className="text-[9.5px] text-label-2">{r.title}</span>
        </motion.div>
        <span className="absolute bottom-[8px] left-[14px] text-[8px] text-label-3">{tt("Ekli saatler de anlaşılır")}</span>
      </Fit>
    </Stage>
  );
}

/** "1.500+250" → 1.750; ↓ ile seçilen satır listede görünür kalır */
function SearchFixDemo() {
  const n = useTick(700);
  const sel = n % 6;
  const rows = [tt("Hesap"), "Discord", "Spotify", tt("Not defteri"), "Steam", tt("Hesap makinesi")];
  const top = Math.max(0, sel - 2) * 15;
  const c = ACCENT.blue;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[10px] top-[8px] flex h-[22px] w-[104px] items-center gap-[5px] rounded-full bg-white/[0.07] px-[8px]">
          <Search size={9} className="text-label-3" />
          <span className="text-[9.5px] text-label">1.500+250</span>
        </div>
        <div className="absolute left-[10px] top-[38px] flex w-[104px] items-center gap-[5px] rounded-full border px-[4px] py-[3px]" style={{ background: tintBg(c, 14), borderColor: tintBg(c, 38) }}>
          <MiniNook color={c} size={14} icon={Calculator} />
          <b className="text-[11px] text-label">1.750</b>
        </div>
        <div className="absolute right-[10px] top-[8px] h-[80px] w-[108px] overflow-hidden rounded-[10px] bg-white/[0.04]">
          <motion.div className="absolute inset-x-[3px]" animate={{ top: 3 - top }} transition={{ type: "spring", stiffness: 300, damping: 28 }}>
            {rows.map((r, i) => (
              <div
                key={r}
                className="mb-[1px] flex h-[14px] items-center justify-between rounded-full px-[6px] text-[8px]"
                style={{ background: i === sel ? tintBg(ACCENT.purple, 18) : "transparent", color: i === sel ? "var(--color-label)" : "var(--color-label-3)" }}
              >
                {r}
                {i === sel && <CornerDownLeft size={7} />}
              </div>
            ))}
          </motion.div>
        </div>
      </Fit>
    </Stage>
  );
}

/** Gece uykuya geçen bilgisayar sabah açılır: vakti geçmiş kapatma yapılmaz, odak turu dönmez */
function AfterSleepDemo() {
  const n = useTick(1600);
  const morning = n % 2 === 1;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <motion.div key={String(morning)} className="absolute left-[14px] top-[12px]" initial={{ opacity: 0, scale: 0.7 }} animate={{ opacity: 1, scale: 1 }}>
          {morning ? <Sun size={18} color={ACCENT.yellow} /> : <Moon size={17} color={tintText(ACCENT.purple)} />}
        </motion.div>
        <div className="absolute left-[44px] top-[12px]">
          <MiniNook color="#ffffff" size={18} eyes={morning ? "happy" : "closed"} />
        </div>
        {[
          { icon: Power, label: tt("Kapat · 23:00"), c: ACCENT.red },
          { icon: Timer, label: tt("Odak · 25 dk"), c: ACCENT.orange },
        ].map((r, i) => (
          <motion.div
            key={r.label}
            className="absolute left-[80px] flex h-[24px] w-[146px] items-center gap-[6px] rounded-full px-[8px]"
            style={{ top: 10 + i * 30, background: tintBg(r.c, 12) }}
            animate={{ opacity: morning ? 0.4 : 1 }}
          >
            <r.icon size={10} color={tintText(r.c)} />
            <span className={`text-[9px] text-label ${morning ? "line-through" : ""}`}>{r.label}</span>
          </motion.div>
        ))}
        <motion.p className="absolute inset-x-[14px] bottom-[10px] text-[8.5px] text-label-3" animate={{ opacity: morning ? 1 : 0 }}>
          {tt("Uyurken vakti geçenler sabah kendiliğinden yapılmaz")}
        </motion.p>
      </Fit>
    </Stage>
  );
}

/** Tam ekranda: Esc önce menüyü kapatır, ada büyük kalır · alarm rakamı ↑↓ ile değişir */
function EscKeysDemo() {
  const n = useTick(900);
  const step = n % 4;
  const menu = step < 2;
  const hour = 7 + Math.max(0, step - 1);
  const key = step === 1 ? "Esc" : step >= 2 ? "↑" : "";
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute inset-x-[10px] top-[6px] h-[84px] rounded-[16px] bg-black">
          <div className="absolute left-[12px] top-[14px] flex items-center gap-[2px]">
            <div className="flex flex-col items-center text-label-3">
              <ChevronUp size={9} />
              <motion.b key={hour} className="font-display text-[22px] leading-none text-label" initial={{ y: -4, opacity: 0 }} animate={{ y: 0, opacity: 1 }}>
                {String(hour).padStart(2, "0")}
              </motion.b>
              <ChevronDown size={9} />
            </div>
            <b className="font-display text-[22px] leading-none text-label-2">:</b>
            <b className="font-display text-[22px] leading-none text-label">30</b>
          </div>
          <div className="absolute right-[12px] top-[14px] h-[16px] w-[70px] rounded-full bg-white/[0.07] px-[6px] text-[8px] leading-[16px] text-label-2">{tt("Her gün")}</div>
          {menu && (
            <motion.div className="absolute right-[12px] top-[34px] w-[70px] rounded-[8px] bg-[#161618] p-[3px]" initial={{ opacity: 0, y: -3 }} animate={{ opacity: step === 1 ? 0.3 : 1, y: 0 }}>
              {[tt("Her gün"), tt("Hafta içi"), tt("Bir kez")].map((x) => (
                <p key={x} className="px-[4px] text-[7.5px] leading-[12px] text-label-2">{x}</p>
              ))}
            </motion.div>
          )}
        </div>
        {key && (
          <motion.span key={key + step} className="absolute bottom-[12px] left-[100px] rounded-[5px] border border-white/20 bg-white/10 px-[6px] py-[1px] text-[9px] font-semibold text-label" initial={{ scale: 0.7 }} animate={{ scale: 1 }}>
            {key}
          </motion.span>
        )}
      </Fit>
    </Stage>
  );
}

/** Cevap akarken durdur: yazılan kısım kalır, hata çıkmaz */
function ChatStopDemo() {
  const n = useTick(1500);
  const stopped = n % 2 === 1;
  const c = ACCENT.purple;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[12px] top-[10px]">
          <MiniNook color={c} size={18} />
        </div>
        <div className="absolute left-[38px] right-[12px] top-[10px] rounded-[12px] bg-white/[0.06] px-[9px] py-[6px] text-[9px] leading-[13px] text-label-2">
          {tt("Hafta sonu için üç fikir: sahilde yürüyüş, yeni bir tarif ve")}
          {!stopped && <motion.span className="ml-[2px] inline-block h-[9px] w-[5px] align-middle" style={{ background: tintText(c) }} animate={{ opacity: [1, 0, 1] }} transition={{ repeat: Infinity, duration: 0.8 }} />}
        </div>
        <motion.span
          className="absolute bottom-[10px] right-[12px] flex items-center gap-[4px] rounded-full px-[8px] py-[3px] text-[8.5px] font-semibold"
          style={{ background: tintBg(c, stopped ? 8 : 18), color: tintText(c) }}
          animate={{ scale: stopped ? 0.94 : 1 }}
        >
          <Square size={7} fill="currentColor" />
          {stopped ? tt("Durduruldu") : tt("Durdur")}
        </motion.span>
      </Fit>
    </Stage>
  );
}

export const DEMOS40 = {
  remindsuffix: RemindSuffixDemo,
  searchfix: SearchFixDemo,
  aftersleep: AfterSleepDemo,
  esckeys: EscKeysDemo,
  chatstop: ChatStopDemo,
};
