/**
 * Yama notu demoları: not defterinde Esc ve temizleme kısayolu, Studio ile adanın ortak sohbeti, sessiz saatlerde
 * kendi istediğin kartlar, takvim ve gece yarısı otomasyonları, Hey Nook dururken serbest mikrofon,
 * köstebek oyunu, telefondan Claude ve Kısayollar için izin.
 */
import { motion } from "motion/react";
import { CalendarDays, Hammer, Mic, MicOff, Moon, Smartphone, Terminal, Zap } from "lucide-react";
import { ACCENT, MiniNook, tintBg, tintText } from "../ui/primitives";
import { tt } from "../../lib/i18n";
import { Fit, Stage, useTick } from "./Demos6";

const Key = ({ k }: { k: string }) => (
  <span className="rounded-[5px] border border-white/20 bg-white/10 px-[5px] py-[1px] text-[8.5px] font-semibold text-label">{k}</span>
);

/** Esc: yazı kalır, yalnızca alandan çıkılır · Ctrl+Shift+⌫: sayfa temizlenir, geri alınabilir */
function ScratchKeysDemo() {
  const n = useTick(1300);
  const step = n % 4; // 0 yazılı · 1 Esc (kalır) · 2 Ctrl+Shift+⌫ (boş) · 3 geri al
  const empty = step === 2;
  const c = ACCENT.yellow;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[12px] top-[8px] h-[64px] w-[140px] rounded-[12px] border px-[9px] py-[7px]" style={{ borderColor: step === 0 ? tintBg(c, 45) : "rgba(255,255,255,.08)", background: "rgba(255,255,255,.04)" }}>
          <motion.div animate={{ opacity: empty ? 0 : 1 }} className="text-[8.5px] leading-[13px] text-label-2">
            <p className="font-semibold text-label">{tt("Alışveriş")}</p>
            <p>- {tt("süt")}</p>
            <p>- {tt("ekmek")}</p>
          </motion.div>
        </div>
        <div className="absolute left-[164px] top-[14px] flex flex-col items-start gap-[6px]">
          {step === 1 && <Key k="Esc" />}
          {step === 2 && (
            <span className="flex gap-[2px]">
              <Key k="Ctrl" />
              <Key k="Shift" />
              <Key k="⌫" />
            </span>
          )}
        </div>
        {step >= 2 && (
          <motion.span initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} className="absolute bottom-[6px] left-[12px] rounded-full px-[8px] py-[2px] text-[8.5px] font-semibold" style={{ background: tintBg(c, 16), color: tintText(c) }}>
            {step === 2 ? tt("Geri al") : tt("Geri alındı")}
          </motion.span>
        )}
      </Fit>
    </Stage>
  );
}

/** Studio'dan yazılan soru adanın sohbetine gider: iki pencere aynı konuşmayı gösterir */
function StudioChatDemo() {
  const n = useTick(1500);
  const sent = n % 2 === 1;
  const c = ACCENT.purple;
  const Bubble = ({ x, label }: { x: number; label: string }) => (
    <div className="absolute top-[10px] h-[76px] w-[100px] rounded-[12px] bg-white/[0.04] p-[6px]" style={{ left: x }}>
      <p className="text-[7.5px] font-semibold uppercase tracking-wide text-label-3">{label}</p>
      <p className="mt-[4px] ml-auto w-fit rounded-[8px] px-[6px] py-[2px] text-[8px] text-label" style={{ background: tintBg(c, 22) }}>
        {tt("Bugün hava?")}
      </p>
      <motion.p className="mt-[4px] w-fit rounded-[8px] bg-white/[0.07] px-[6px] py-[2px] text-[8px] text-label-2" animate={{ opacity: sent ? 1 : 0 }}>
        {tt("Güneşli, 18°")}
      </motion.p>
    </div>
  );
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Bubble x={12} label="Studio" />
        <Bubble x={128} label={tt("Ada")} />
        <motion.div className="absolute left-[108px] top-[40px]" animate={{ x: sent ? 6 : 0 }}>
          <MiniNook color={c} size={16} eyes="happy" />
        </motion.div>
      </Fit>
    </Stage>
  );
}

/** Sessiz saatlerde bildirimler susar, "Duydum" gibi kendi istediğin kartlar çıkar */
function QuietOwnDemo() {
  const n = useTick(1400);
  const show = n % 2 === 1;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <span className="absolute left-[12px] top-[10px] flex items-center gap-[4px] rounded-full px-[7px] py-[2px] text-[8.5px]" style={{ background: tintBg(ACCENT.purple, 16), color: tintText(ACCENT.purple) }}>
          <Moon size={9} />
          {tt("Sessiz saatler")}
        </span>
        <div className="absolute left-[12px] top-[36px] flex h-[20px] w-[96px] items-center gap-[5px] rounded-full bg-white/[0.05] px-[7px] text-[8px] text-label-3 line-through">
          <MiniNook color="#5865f2" size={11} />
          Discord
        </div>
        <motion.div
          className="absolute left-[118px] top-[30px] flex h-[34px] w-[110px] items-center gap-[6px] rounded-[12px] bg-black px-[8px]"
          animate={{ opacity: show ? 1 : 0, y: show ? 0 : 6 }}
        >
          <Mic size={11} color={tintText(ACCENT.teal)} />
          <span className="text-[8.5px] text-label">{tt("Duydum: ışıkları kapat")}</span>
        </motion.div>
      </Fit>
    </Stage>
  );
}

/** Yıllardır süren tekrarlı etkinlik görünür · 23:59 otomasyonu kaçmaz */
function CalendarNightDemo() {
  const n = useTick(1500);
  const late = n % 2 === 1;
  const c = ACCENT.blue;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute left-[12px] top-[10px] w-[110px] rounded-[12px] bg-white/[0.04] p-[7px]">
          <p className="flex items-center gap-[4px] text-[8px] text-label-3">
            <CalendarDays size={9} /> {tt("Her gün · 2012'den beri")}
          </p>
          <p className="mt-[5px] rounded-[7px] px-[6px] py-[3px] text-[8.5px] text-label" style={{ background: tintBg(c, 18) }}>
            {tt("Sabah ilacı")} · 08:00
          </p>
        </div>
        <div className="absolute left-[132px] top-[10px] w-[96px] rounded-[12px] bg-white/[0.04] p-[7px]">
          <motion.p key={String(late)} className="font-display text-[18px] font-semibold leading-none text-label" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            {late ? "00:00" : "23:59"}
          </motion.p>
          <p className="mt-[5px] flex items-center gap-[4px] text-[8px]" style={{ color: tintText(ACCENT.yellow) }}>
            <Zap size={9} /> {late ? tt("Çalıştı") : tt("Gece modu")}
          </p>
        </div>
      </Fit>
    </Stage>
  );
}

/** Oyunda Hey Nook dinlemeyi bırakınca mikrofon da kapanır, Windows'taki simge söner */
function MicFreeDemo() {
  const n = useTick(1500);
  const game = n % 2 === 1;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <div className="absolute inset-x-[12px] bottom-[10px] flex h-[22px] items-center justify-end gap-[8px] rounded-[8px] bg-white/[0.05] px-[8px]">
          <motion.span animate={{ opacity: game ? 0.25 : 1 }}>{game ? <MicOff size={10} className="text-label-3" /> : <Mic size={10} color={ACCENT.orange} />}</motion.span>
          <span className="text-[8.5px] text-label-2">21:40</span>
        </div>
        <motion.span
          key={String(game)}
          className="absolute left-[12px] top-[14px] rounded-full px-[8px] py-[3px] text-[9px] font-semibold"
          style={{ background: tintBg(game ? ACCENT.red : ACCENT.teal, 16), color: tintText(game ? ACCENT.red : ACCENT.teal) }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
        >
          {game ? tt("Oyunda · Hey Nook dinlenmiyor") : tt("\"Hey Nook\" dinleniyor")}
        </motion.span>
      </Fit>
    </Stage>
  );
}

/** Aynı delikten yeni çıkan köstebek kendi süresi kadar kalır */
function MoleDemo() {
  const n = useTick(500);
  const step = n % 6;
  return (
    <Stage>
      <Fit w={240} h={96}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="absolute top-[52px] h-[14px] w-[44px] rounded-[50%] bg-white/[0.08]" style={{ left: 40 + i * 60 }} />
        ))}
        <motion.div className="absolute" style={{ left: 102 + 12, top: 30 }} animate={{ y: step === 1 ? 12 : step >= 2 ? 0 : 12, opacity: step === 1 ? 0 : step === 0 ? 0 : 1 }}>
          <MiniNook color={ACCENT.orange} size={20} eyes={step >= 2 ? "open" : "closed"} />
        </motion.div>
        {step === 1 && <Hammer size={14} className="absolute left-[126px] top-[18px] text-label" />}
      </Fit>
    </Stage>
  );
}

/** Telefondan Claude'a yazmak ve Kısayollar "uzaktan kontrol" açıkken */
function PhoneClaudeDemo() {
  const n = useTick(1500);
  const on = n % 2 === 1;
  const c = ACCENT.blue;
  return (
    <Stage>
      <Fit w={240} h={96}>
        <Smartphone size={26} className="absolute left-[18px] top-[30px] text-label-2" />
        <div className="absolute left-[56px] top-[14px] flex h-[22px] w-[170px] items-center justify-between rounded-full bg-white/[0.06] px-[9px]">
          <span className="text-[8.5px] text-label-2">{tt("Telefondan uzaktan kontrol")}</span>
          <motion.span className="relative h-[12px] w-[22px] rounded-full" animate={{ background: on ? c : "rgba(255,255,255,.15)" }}>
            <motion.i className="absolute top-[2px] h-[8px] w-[8px] rounded-full bg-white" animate={{ left: on ? 12 : 2 }} />
          </motion.span>
        </div>
        <motion.div className="absolute left-[56px] top-[46px] flex h-[24px] w-[170px] items-center gap-[6px] rounded-full px-[9px]" animate={{ opacity: on ? 1 : 0.35 }} style={{ background: tintBg(ACCENT.orange, 12) }}>
          <Terminal size={10} color={tintText(ACCENT.orange)} />
          <span className="text-[8.5px] text-label">{on ? tt("Claude'a gönderildi") : tt("Önce uzaktan kontrolü aç")}</span>
        </motion.div>
      </Fit>
    </Stage>
  );
}

export const DEMOS41 = {
  scratchkeys: ScratchKeysDemo,
  studiochat: StudioChatDemo,
  quietown: QuietOwnDemo,
  calendarnight: CalendarNightDemo,
  micfree: MicFreeDemo,
  molefix: MoleDemo,
  phoneclaude: PhoneClaudeDemo,
};
