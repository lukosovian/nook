import { useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Bell, BellOff, ChevronLeft, ChevronRight, Hourglass, Link2, Plus, Repeat, Video, X } from "lucide-react";
import { useScrollMemory } from "../../hooks/useScrollMemory";
import { spring } from "../../lib/motion";
import { dayKey, occursOn, remindAt, useNook, type CalEvent, type EventRepeat, type ExtEvent } from "../../store/nook";
import { ACCENT, tintBg, tintText } from "../ui/primitives";
import { tt, locale } from "../../lib/i18n";
import { nextCountdowns } from "../../lib/countdown";
import { extDays } from "../../lib/ics";
import { joinMeeting } from "../../lib/deck";

const COLOR = ACCENT.blue;
/** Abone takvimden (Google/Outlook) gelenler */
const EXT = ACCENT.purple;

/** Hatırlatma seçenekleri (dakika önce; -1 = yok). Tıkladıkça sıradakine geçer. */
const REMIND: { min: number; label: string }[] = [
  { min: 0, label: tt("Vaktinde") },
  { min: 10, label: tt("10 dk önce") },
  { min: 60, label: tt("1 sa önce") },
  { min: 1440, label: tt("1 gün önce") },
  { min: -1, label: tt("Hatırlatma yok") },
];

/** Tekrar seçenekleri; tıkladıkça sıradakine geçer */
const REPEAT: { id: EventRepeat | undefined; label: string }[] = [
  { id: undefined, label: tt("Bir kez") },
  { id: "week", label: tt("Her hafta") },
  { id: "month", label: tt("Her ay") },
  { id: "year", label: tt("Her yıl") },
];

/** "930", "9.30", "09:30" → "09:30"; boş → ""; geçersiz → null */
function parseTime(v: string): string | null {
  const t = v.trim();
  if (!t) return "";
  const m = t.match(/^(\d{1,2})(?:[:.\s]?(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/**
 * Takvim: solda ay (etkinlikli günlerde nokta), sağda seçili günün etkinlikleri ve ekleme satırı.
 * Saatli etkinliğe hatırlatma kurulursa o an alarm gibi çalar (sesi Ayarlar › Alarm sesi).
 */
export function CalendarPanel() {
  // Hatırlatıcı modülünün tek başına hatırlatmaları takvimde etkinlik sayılmaz
  const all = useNook((s) => s.events);
  const events = useMemo(() => all.filter((e) => !e.reminder), [all]);
  const ext = useNook((s) => s.extEvents);
  const today = dayKey();
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });

  const busyDays = useMemo(() => new Set(events.map((e) => e.day)), [events]);
  // Tekrarlı etkinlikler ızgaradaki her tekrar gününde de nokta koyar
  const repeating = useMemo(() => events.filter((e) => e.repeat), [events]);
  // Birkaç gün süren abone etkinlik, kapladığı her günde görünür
  const extByDay = useMemo(() => {
    const m = new Map<string, ExtEvent[]>();
    for (const e of ext) for (const k of extDays(e)) m.set(k, [...(m.get(k) ?? []), e]);
    return m;
  }, [ext]);
  const list = events.filter((e) => occursOn(e, day));
  const extList = extByDay.get(day) ?? [];
  // Geri sayılan günler: "Tatil · 12 gün" (yalnızca çizimde hesaplanır)
  const countdowns = nextCountdowns(events, 2);

  // Pazartesiyle başlayan 6 haftalık ızgara
  const cells = useMemo(() => {
    const first = new Date(month);
    const shift = (first.getDay() + 6) % 7;
    return Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - shift + i));
  }, [month]);
  // Kısa gün adları (Pzt Sal Çar…): tek harf Türkçede karışıyordu (P/P, C/C)
  const weekdays = useMemo(() => cells.slice(0, 7).map((d) => d.toLocaleDateString(locale(), { weekday: "short" }).replace(/\.$/, "").slice(0, 3)), [cells]);
  // Bugün bu ızgaradaysa sütun başlığı vurgulu
  const todayCol = cells.some((c) => dayKey(c) === today) ? (new Date().getDay() + 6) % 7 : -1;

  const go = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const pick = (d: Date) => {
    setDay(dayKey(d));
    if (d.getMonth() !== month.getMonth()) setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
  };

  const [y, m, d] = day.split("-").map(Number);
  const dayLabel = new Date(y, m - 1, d).toLocaleDateString(locale(), { day: "numeric", month: "long", weekday: "long" });

  return (
    <div className="flex h-full flex-col gap-1.5">
    <div className="flex min-h-0 flex-1 gap-3">
      {/* Ay */}
      <div className="flex w-[36%] min-w-[176px] max-w-[300px] shrink-0 flex-col">
        <div className="mb-1 flex items-center justify-between">
          <button onClick={() => go(-1)} className="flex h-5 w-5 items-center justify-center rounded-full text-label-3 hover:bg-well-hi hover:text-label" aria-label={tt("Önceki ay")}>
            <ChevronLeft size={12} strokeWidth={2.6} />
          </button>
          <button
            onClick={() => {
              const now = new Date();
              setMonth(new Date(now.getFullYear(), now.getMonth(), 1));
              setDay(today);
            }}
            className="text-[11.5px] font-medium capitalize text-label hover:text-label-2"
            title={tt("Bugüne dön")}
          >
            {month.toLocaleDateString(locale(), { month: "long", year: "numeric" })}
          </button>
          <button onClick={() => go(1)} className="flex h-5 w-5 items-center justify-center rounded-full text-label-3 hover:bg-well-hi hover:text-label" aria-label={tt("Sonraki ay")}>
            <ChevronRight size={12} strokeWidth={2.6} />
          </button>
        </div>
        <div className="grid grid-cols-7 text-center text-[9px] font-medium text-label-3">
          {weekdays.map((w, i) => (
            <span
              key={i}
              className="rounded-t-[5px] py-px"
              style={{ background: i > 4 ? tintBg(COLOR, 6) : undefined, ...(i === todayCol ? { color: tintText(COLOR), fontWeight: 700 } : {}) }}
            >
              {w}
            </span>
          ))}
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
          {cells.map((c, i) => {
            const k = dayKey(c);
            const other = c.getMonth() !== month.getMonth();
            const sel = k === day;
            const isToday = k === today;
            const busy = busyDays.has(k) || repeating.some((e) => occursOn(e, k));
            return (
              <button
                key={k}
                onClick={() => pick(c)}
                className={`relative flex items-center justify-center ${i >= 35 ? "rounded-b-[5px]" : ""}`}
                style={i % 7 > 4 ? { background: tintBg(COLOR, 6) } : undefined}
              >
                {/* Hücre ne kadar büyürse büyüsün (tam ekran) seçim yuvarlak kalır, noktalar sayının altında */}
                <span className="relative flex h-[22px] w-[22px] items-center justify-center">
                {sel && <motion.span layoutId="cal-sel" className="absolute inset-0 rounded-full" style={{ background: tintBg(COLOR, 30) }} transition={spring.pop} />}
                <span
                  className={`relative text-[10.5px] tabular-nums ${other ? "text-label-3/50" : sel ? "font-semibold" : "text-label-2"}`}
                  style={isToday ? { color: tintText(COLOR), fontWeight: 700 } : sel ? { color: "var(--color-label)" } : undefined}
                >
                  {c.getDate()}
                </span>
                {(busy || extByDay.has(k)) && (
                  <span className="absolute bottom-[1px] flex gap-[2px]">
                    {busy && <span className="h-[3px] w-[3px] rounded-full" style={{ background: other ? tintBg(COLOR, 40) : COLOR }} />}
                    {extByDay.has(k) && <span className="h-[3px] w-[3px] rounded-full" style={{ background: other ? tintBg(EXT, 40) : EXT }} />}
                  </span>
                )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Gün */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="mb-1.5 flex items-center gap-1.5">
          <p className="min-w-0 flex-1 truncate text-[12px] font-medium capitalize text-label">
            {dayLabel}
            {day === today && <span className="ml-1.5 text-[10px] font-normal normal-case" style={{ color: tintText(COLOR) }}>{tt("bugün")}</span>}
          </p>
          {countdowns.map((c) => (
            <span
              key={c.id}
              className="flex max-w-[130px] shrink-0 items-center gap-1 rounded-full px-2 py-[1px] text-[10px] font-semibold"
              style={{ background: tintBg(ACCENT.orange, 16), color: tintText(ACCENT.orange) }}
              title={tt("Geri sayılan gün")}
            >
              <Hourglass size={9} strokeWidth={2.6} className="shrink-0" />
              <span className="truncate">{c.title}</span>
              <span className="shrink-0 tabular-nums">· {c.days === 0 ? tt("bugün") : tt("{0} gün", c.days)}</span>
            </span>
          ))}
        </div>
        <DayList list={list} ext={extList} day={day} />
      </div>
    </div>
    <AddRow day={day} />
    </div>
  );
}

function DayList({ list, ext, day }: { list: CalEvent[]; ext: ExtEvent[]; day: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  useScrollMemory("calendar", scroller);
  const alarms = useNook((s) => s.alarms);
  const joinOn = useNook((s) => s.settings.meetingJoin);
  return (
    <div ref={scroller} className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
      {!list.length && !ext.length && <p className="pt-4 text-center text-[11px] text-label-3">{tt("Bu gün boş")}</p>}
      {ext.map((e) => (
        <div
          key={e.id}
          className="flex h-8 items-center gap-2 rounded-full border pl-2.5 pr-2"
          style={{ background: tintBg(EXT, 9), borderColor: tintBg(EXT, 26) }}
          title={tt("Abone takvimden · {0}", e.allDay ? tt("gün boyu") : `${e.time}–${new Date(e.end).toTimeString().slice(0, 5)}`)}
        >
          <span className="w-9 shrink-0 font-display text-[12.5px] font-medium tabular-nums" style={{ color: tintText(EXT) }}>
            {(e.day === day && e.time) || tt("Gün")}
          </span>
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-label">{e.title}</span>
          {/* Toplantı bağlantısı varsa ve bitmediyse: bağlantıyı açar, Toplantı modunu çalıştırır */}
          {joinOn && e.link && Math.max(e.end, e.start + 3600_000) > Date.now() ? (
            <button
              onClick={() => void joinMeeting(e.link!)}
              title={tt("Bağlantıyı aç, mikrofonu kapat ve bir saat sessize al")}
              className="flex h-5 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-semibold transition-transform active:scale-95"
              style={{ background: tintBg(EXT, 20), borderColor: tintBg(EXT, 46), color: tintText(EXT) }}
            >
              <Video size={10} strokeWidth={2.5} />
              {tt("Katıl")}
            </button>
          ) : (
            <Link2 size={10} strokeWidth={2.4} className="shrink-0" style={{ color: tintText(EXT) }} />
          )}
        </div>
      ))}
      <AnimatePresence initial={false}>
        {list.map((e) => {
          // Hatırlatma kurulu ve henüz çalmadı mı
          const pending = !!e.alarmId && alarms.some((a) => a.id === e.alarmId && a.enabled);
          const at = remindAt(e);
          return (
            <motion.div
              key={e.id}
              layout
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, x: 20 }}
              transition={spring.pop}
              className="flex h-8 items-center gap-2 rounded-full border pl-2.5 pr-1.5"
              style={{ background: tintBg(COLOR, 9), borderColor: tintBg(COLOR, 26) }}
            >
              <span className="w-9 shrink-0 font-display text-[12.5px] font-medium tabular-nums" style={{ color: tintText(COLOR) }}>
                {e.time || tt("Gün")}
              </span>
              <span className="min-w-0 flex-1 truncate text-[11.5px] text-label">{e.title}</span>
              {/* Geri say: gün gelene dek üstte "Tatil · 12 gün" diye görünür */}
              <button
                onClick={() => useNook.setState((s) => ({ events: s.events.map((x) => (x.id === e.id ? { ...x, countdown: !x.countdown } : x)) }))}
                title={e.countdown ? tt("Geri sayılıyor (kapatmak için tıkla)") : tt("Bu güne geri say")}
                aria-label={tt("Bu güne geri say")}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-well-hi"
                style={{ color: e.countdown ? tintText(ACCENT.orange) : "var(--color-label-3)", opacity: e.countdown ? 1 : 0.5 }}
              >
                <Hourglass size={10} strokeWidth={2.4} />
              </button>
              {e.repeat && (
                <span className="flex shrink-0 items-center text-label-3" title={REPEAT.find((r) => r.id === e.repeat)?.label}>
                  <Repeat size={10} strokeWidth={2.4} />
                </span>
              )}
              {e.remind >= 0 && (
                <span
                  className="flex shrink-0 items-center"
                  style={{ color: pending ? tintText(ACCENT.yellow) : "var(--color-label-3)" }}
                  title={at ? new Date(at).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : undefined}
                >
                  <Bell size={10} strokeWidth={2.4} />
                </span>
              )}
              <button
                onClick={() => useNook.getState().removeEvent(e.id)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-label-3 hover:bg-well-hi hover:text-label"
                aria-label={tt("Sil")}
              >
                <X size={11} strokeWidth={2.6} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

/** Ekleme satırı: başlık · saat (boşsa gün boyu) · hatırlatma · ekle */
function AddRow({ day }: { day: string }) {
  const [title, setTitle] = useState("");
  const [time, setTime] = useState("");
  const [remind, setRemind] = useState(1);
  const [repeat, setRepeat] = useState(0);
  const rp = REPEAT[repeat];
  const [bad, setBad] = useState(false);
  const [countdown, setCountdown] = useState(false);
  const opt = REMIND[remind];

  const add = () => {
    const t = parseTime(time);
    if (t === null) return setBad(true);
    if (!title.trim()) return;
    useNook.getState().addEvent({ day, time: t, title: title.trim(), remind: opt.min, ...(rp.id ? { repeat: rp.id } : {}), ...(countdown ? { countdown } : {}) });
    setTitle("");
    setTime("");
    setCountdown(false);
  };

  return (
    <div className="flex shrink-0 items-center gap-1">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
        placeholder={tt("Etkinlik ekle")}
        spellCheck={false}
        className="h-7 min-w-0 flex-1 rounded-full bg-well px-3 text-[11.5px] text-label outline-none placeholder:text-label-3 focus:bg-well-hi"
      />
      <input
        value={time}
        onChange={(e) => (setTime(e.target.value), setBad(false))}
        onKeyDown={(e) => e.key === "Enter" && add()}
        placeholder="--:--"
        title={tt("Saat (boş bırakırsan gün boyu)")}
        maxLength={5}
        className="h-7 w-[50px] shrink-0 rounded-full bg-well text-center text-[11.5px] tabular-nums text-label outline-none placeholder:text-label-3 focus:bg-well-hi"
        style={bad ? { boxShadow: `inset 0 0 0 1px ${ACCENT.red}` } : undefined}
      />
      <button
        onClick={() => setRemind((r) => (r + 1) % REMIND.length)}
        title={opt.label}
        className="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-[10.5px] font-medium"
        style={
          opt.min < 0
            ? { background: "rgb(255 255 255 / 0.04)", borderColor: "rgb(255 255 255 / 0.08)", color: "var(--color-label-3)" }
            : { background: tintBg(ACCENT.yellow, 10), borderColor: tintBg(ACCENT.yellow, 30), color: tintText(ACCENT.yellow) }
        }
      >
        {opt.min < 0 ? <BellOff size={11} strokeWidth={2.4} /> : <Bell size={11} strokeWidth={2.4} />}
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span key={remind} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }} transition={{ duration: 0.12 }}>
            {opt.min < 0 ? tt("Yok") : opt.label}
          </motion.span>
        </AnimatePresence>
      </button>
      <button
        onClick={() => setRepeat((r) => (r + 1) % REPEAT.length)}
        title={rp.id ? tt("{0} tekrarlar", rp.label) : tt("Tekrar yok")}
        className="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-[10.5px] font-medium"
        style={
          rp.id
            ? { background: tintBg(COLOR, 12), borderColor: tintBg(COLOR, 34), color: tintText(COLOR) }
            : { background: "rgb(255 255 255 / 0.04)", borderColor: "rgb(255 255 255 / 0.08)", color: "var(--color-label-3)" }
        }
      >
        <Repeat size={11} strokeWidth={2.4} />
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span key={repeat} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }} transition={{ duration: 0.12 }}>
            {rp.label}
          </motion.span>
        </AnimatePresence>
      </button>
      <button
        onClick={() => setCountdown((c) => !c)}
        title={countdown ? tt("Geri sayılacak: gün gelene dek üstte görünür") : tt("Bu güne geri say")}
        aria-label={tt("Bu güne geri say")}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border"
        style={
          countdown
            ? { background: tintBg(ACCENT.orange, 14), borderColor: tintBg(ACCENT.orange, 40), color: tintText(ACCENT.orange) }
            : { background: "rgb(255 255 255 / 0.04)", borderColor: "rgb(255 255 255 / 0.08)", color: "var(--color-label-3)" }
        }
      >
        <Hourglass size={11} strokeWidth={2.4} />
      </button>
      <motion.button
        whileTap={{ scale: 0.9 }}
        transition={spring.pop}
        onClick={add}
        disabled={!title.trim()}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border disabled:opacity-40"
        style={{ background: tintBg(COLOR, 18), borderColor: tintBg(COLOR, 45), color: tintText(COLOR) }}
        aria-label={tt("Ekle")}
      >
        <Plus size={13} strokeWidth={2.6} />
      </motion.button>
    </div>
  );
}
