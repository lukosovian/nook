/** Tüm panellerin paylaştığı görsel yapı taşları — Grok Bot'tan ilham alan dil. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { spring } from "../../lib/motion";
import { useNook } from "../../store/nook";
import { tt, locale } from "../../lib/i18n";

/** Vurgu renkleri */
export const ACCENT = {
  teal: "var(--color-teal)",
  red: "var(--color-red)",
  orange: "var(--color-orange)",
  purple: "var(--color-purple)",
  blue: "var(--color-blue)",
  green: "var(--color-green)",
  pink: "var(--color-pink)",
  yellow: "var(--color-yellow)",
  gray: "#8a8a93",
} as const;
export type Accent = keyof typeof ACCENT;

/** Seviyeye göre renk (pil, doluluk). `invert`: yüksek değer kötü (CPU, disk). */
export function levelAccent(pct: number, invert = false): Accent {
  const p = invert ? 100 - pct : pct;
  return p <= 15 ? "red" : p <= 30 ? "orange" : "teal";
}
export const levelColor = (pct: number, invert = false) => ACCENT[levelAccent(pct, invert)];

/** Renkli rengin açık tonu (çip metni için) */
export const tintText = (c: string) => `color-mix(in srgb, ${c} 70%, white)`;
export const tintBg = (c: string, pct = 13) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;

export function Card({ className = "", children, style }: { className?: string; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div className={`nook-card rounded-card ${className}`} style={style}>
      {children}
    </div>
  );
}

/** İç kuyucuk: kart içindeki ikincil yüzey */
export function Well({ className = "", children, style }: { className?: string; children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div className={`rounded-row bg-well ${className}`} style={style}>
      {children}
    </div>
  );
}

/**
 * Mini Nook avatarı: renkli küçük küre + iki göz. Çiplerde ikon yerine kullanılır
 * (Grok Bot'taki renkli mini botlar gibi). `icon` verilirse gözler yerine ikon çizilir.
 */
export function MiniNook({
  color,
  size = 20,
  eyes = "open",
  icon: Icon,
}: {
  color: string;
  size?: number;
  eyes?: "open" | "happy" | "closed" | "side";
  icon?: LucideIcon;
}) {
  const ew = size * 0.15;
  const eh = eyes === "open" || eyes === "side" ? size * 0.32 : size * 0.1;
  return (
    <span
      className="relative flex shrink-0 items-center justify-center rounded-full"
      style={{
        width: size,
        height: size,
        background: `radial-gradient(circle at 35% 30%, color-mix(in srgb, ${color} 55%, white) 0%, ${color} 45%, color-mix(in srgb, ${color} 70%, black) 100%)`,
        boxShadow: `0 0 10px -2px ${color}`,
      }}
    >
      {Icon ? (
        <Icon size={size * 0.55} strokeWidth={2.4} className="text-black/75" />
      ) : (
        <span className="flex items-center" style={{ gap: size * 0.14, transform: eyes === "side" ? `translateX(${size * 0.16}px)` : undefined, marginTop: size * 0.06 }}>
          {[0, 1].map((i) => (
            <span
              key={i}
              className="block bg-black/85"
              style={{
                width: ew,
                height: eh,
                borderRadius: eyes === "happy" ? `${ew}px ${ew}px 1px 1px` : ew,
              }}
            />
          ))}
        </span>
      )}
    </span>
  );
}

/** Grok Bot çipi: renkli zemin + ince renkli kenar + avatar + etiket. */
export function Chip({
  color,
  label,
  sub,
  avatar,
  onClick,
  active = true,
  className = "",
  title,
}: {
  color: string;
  label: React.ReactNode;
  sub?: React.ReactNode;
  avatar?: React.ReactNode;
  onClick?: () => void;
  /** Pasifken soluk görünür */
  active?: boolean;
  className?: string;
  title?: string;
}) {
  const Comp = onClick ? motion.button : motion.div;
  return (
    <Comp
      onClick={onClick}
      title={title}
      whileTap={onClick ? { scale: 0.95 } : undefined}
      transition={spring.pop}
      className={`flex min-w-0 items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-left transition-colors ${className}`}
      style={{
        background: active ? tintBg(color, 14) : "rgb(255 255 255 / 0.03)",
        borderColor: active ? tintBg(color, 38) : "rgb(255 255 255 / 0.06)",
      }}
    >
      {avatar}
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-[12px] font-medium" style={{ color: active ? tintText(color) : "var(--color-label-2)" }}>
          {label}
        </span>
        {sub && <span className="block truncate text-[10.5px] text-label-3">{sub}</span>}
      </span>
    </Comp>
  );
}

/**
 * Boş durum: modülün renginde uyuklayan mini Nook, iki satır ve (varsa) tek bir eylem düğmesi.
 * `icon` eski çağrılar için duruyor; çizilmez.
 */
export function EmptyState({
  title,
  hint,
  color = "#8a8a93",
  action,
}: {
  icon?: LucideIcon;
  title: string;
  hint: string;
  color?: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2.5 text-center">
      <span className="relative">
        <MiniNook color={color} size={34} eyes="closed" />
        <motion.span
          aria-hidden
          className="absolute -right-2.5 -top-2 font-round text-[10.5px] font-extrabold"
          style={{ color: tintText(color) }}
          animate={{ opacity: [0.2, 0.9, 0.2], y: [1, -2, 1] }}
          transition={{ duration: 2.6, repeat: Infinity, ease: "easeInOut" }}
        >
          z
        </motion.span>
      </span>
      <div>
        <p className="text-[13px] font-medium text-label">{title}</p>
        <p className="mx-auto mt-0.5 max-w-[340px] text-[11px] text-label-3">{hint}</p>
      </div>
      {action && (
        <motion.button
          whileTap={{ scale: 0.94 }}
          transition={spring.pop}
          onClick={action.onClick}
          className="h-7 rounded-full border px-3.5 text-[11.5px] font-semibold"
          style={{ background: tintBg(color, 16), borderColor: tintBg(color, 42), color: tintText(color) }}
        >
          {action.label}
        </motion.button>
      )}
    </div>
  );
}

/**
 * Bölümün tek ana düğmesi: 36 px, modül renginde üstten ışık alan dolgu. Açık renklerde (sarı, turkuaz,
 * turuncu) yazı koyu, koyu renklerde (mor, mavi, kırmızı) beyaz olur.
 */
export function PrimaryButton({
  color = ACCENT.purple,
  onClick,
  disabled,
  children,
  className = "",
  title,
}: {
  color?: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <motion.button
      whileTap={{ scale: 0.95 }}
      transition={spring.pop}
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={`flex h-9 items-center justify-center gap-1.5 rounded-row px-4 text-[12.5px] font-bold disabled:opacity-40 ${className}`}
      style={{
        background: `linear-gradient(180deg, color-mix(in srgb, ${color} 70%, white), ${color})`,
        // Rengin açıklığına göre: açık dolguda koyu, koyu dolguda beyaz yazı
        color: `oklch(from ${color} clamp(0.17, (0.68 - l) * 999, 1) 0 0)`,
        boxShadow: `inset 0 1px 0 rgb(255 255 255 / 0.4), 0 6px 16px -8px ${color}`,
      }}
    >
      {children}
    </motion.button>
  );
}

/** Bölüm başlığı: küçük, büyük harf, aralıklı. `color` verilirse o rengin açık tonu. */
export function SectionLabel({ children, color, className = "" }: { children: React.ReactNode; color?: string; className?: string }) {
  return (
    <p className={`text-[10.5px] font-semibold uppercase tracking-[0.08em] ${color ? "" : "text-label-3"} ${className}`} style={color ? { color: tintText(color) } : undefined}>
      {children}
    </p>
  );
}

/** Küçük metin düğmesi */
export function TextButton({
  onClick,
  disabled,
  children,
  tone = "default",
}: {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  tone?: "default" | "danger";
}) {
  return (
    <motion.button
      whileTap={{ scale: 0.94 }}
      transition={spring.pop}
      disabled={disabled}
      onClick={onClick}
      className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-35 ${
        tone === "danger" ? "border border-red/30 bg-red/[0.07] text-red/90 enabled:hover:border-red/50 enabled:hover:bg-red/15" : "text-label-2 enabled:hover:bg-well-hi enabled:hover:text-label"
      }`}
    >
      {children}
    </motion.button>
  );
}

/** Anahtar: topuz küçük bir küre; açıkken iz renkli parlar. */
export function Toggle({ on, onChange, color = ACCENT.teal, label }: { on: boolean; onChange: (v: boolean) => void; color?: string; /** Ekran okuyucu için ad (yanında görünür etiket yoksa) */ label?: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative flex h-[18px] w-[34px] shrink-0 items-center rounded-full border p-[2px] transition-colors duration-200 ${on ? "justify-end" : "justify-start"}`}
      style={{ background: on ? tintBg(color, 30) : "rgb(255 255 255 / 0.05)", borderColor: on ? tintBg(color, 60) : "rgb(255 255 255 / 0.08)" }}
    >
      <motion.span
        layout
        transition={{ type: "spring", stiffness: 700, damping: 32 }}
        className="h-3 w-3 rounded-full"
        style={{
          background: on
            ? `radial-gradient(circle at 35% 30%, #fff 0%, color-mix(in srgb, ${color} 60%, white) 60%, ${color} 100%)`
            : "radial-gradient(circle at 35% 30%, #fff 0%, #bdbdc6 70%, #8c8c96 100%)",
          boxShadow: on ? `0 0 8px ${color}` : "0 1px 2px rgba(0,0,0,0.5)",
        }}
      />
    </button>
  );
}

/** Segment seçici: seçili parça renkli çip gibi. */
export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  id,
  color = ACCENT.teal,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  id: string;
  color?: string;
}) {
  return (
    <div className="flex shrink-0 gap-0.5 rounded-full bg-well p-[2px]">
      {options.map((o) => (
        <button
          key={String(o.id)}
          onClick={() => onChange(o.id)}
          className={`relative whitespace-nowrap rounded-full px-2 py-[2px] text-[10.5px] font-medium transition-colors ${value === o.id ? "" : "text-label-3 hover:text-label-2"}`}
          style={value === o.id ? { color: tintText(color) } : undefined}
        >
          {value === o.id && (
            <motion.span
              layoutId={`seg-${id}`}
              className="absolute inset-0 rounded-full border"
              style={{ background: tintBg(color, 16), borderColor: tintBg(color, 40) }}
              transition={spring.pop}
            />
          )}
          <span className="relative">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** İnce ilerleme çubuğu */
export function Bar({ pct, color, className = "" }: { pct: number; color: string; className?: string }) {
  return (
    <div className={`h-[3px] overflow-hidden rounded-full bg-white/[0.07] ${className}`}>
      <motion.div
        className="h-full rounded-full"
        style={{ background: color, boxShadow: `0 0 6px ${color}` }}
        initial={false}
        animate={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
        transition={{ type: "spring", stiffness: 120, damping: 20 }}
      />
    </div>
  );
}

/**
 * Açılır seçim — Windows'un kendi listesi adanın (pencerenin) dışına taşıyordu; imleç oraya
 * gidince ada kapanıp seçim yapılamıyordu. Bu liste her zaman adanın içinde açılır.
 * Klavyeyle de: ↑↓ / Home / End, harfle atlama, Enter ya da Boşluk seçer; kapanınca odak düğmeye döner.
 */
export function Dropdown<T extends string | number>({
  options,
  value,
  onChange,
  color = ACCENT.teal,
  maxWidth = 170,
  label,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  color?: string;
  maxWidth?: number;
  /** Ekran okuyucu için ad (ne seçildiği) */
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const current = options.find((o) => o.id === value);
  // Klavyeyle vurgulanan satır; kb: klavyeyle açıldı ya da gezildi (halka ve alt ipucu görünür)
  const [hi, setHi] = useState(0);
  const [kb, setKb] = useState(false);
  const typed = useRef({ text: "", at: 0 });
  const show = (o: boolean, viaKey = false) => {
    if (o) {
      setHi(Math.max(0, options.findIndex((x) => x.id === value)));
      setKb(viaKey);
    }
    setOpen(o);
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  // Açıkken ada kapanmasın
  useEffect(() => {
    useNook.getState().setHold("dropdown", open);
    return () => useNook.getState().setHold("dropdown", false);
  }, [open]);

  // Adanın sınırları içinde: altta yer varsa aşağı, yoksa yukarı açılır
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const b = button.current.getBoundingClientRect();
    const island = button.current.closest("[data-island]")?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    const pad = 8;
    const want = options.length * 26 + 8 + (kb ? 28 : 0);
    const below = island.bottom - pad - (b.bottom + 4);
    const above = b.top - 4 - (island.top + 36);
    const down = below >= want || below >= above;
    const maxHeight = Math.max(60, Math.min(want, down ? below : above));
    const width = Math.max(b.width, 150);
    const left = Math.min(Math.max(island.left + pad, b.right - width), island.right - pad - width);
    setPos({ left, top: down ? b.bottom + 4 : b.top - 4 - maxHeight, width, maxHeight });
  }, [open, options.length, kb]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc yalnızca menüyü kapatsın (tam ekran ada da kapanmasın)
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    // Arkadaki liste tekerlekle kaydırılırsa menü yerinde kalmasın (programlı kaydırmalar kapatmaz)
    const scroll = (e: Event) => !menu.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("wheel", scroll, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("wheel", scroll, true);
    };
  }, [open]);

  // Açılınca odak seçili satıra geçer ve o satır ortada görünür
  useEffect(() => {
    if (!open || !pos) return;
    const el = menu.current?.querySelector<HTMLElement>("[data-selected]") ?? menu.current?.querySelector<HTMLElement>("[role=option]");
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "center" });
  }, [open, pos]);

  const move = (i: number) => {
    const n = Math.max(0, Math.min(options.length - 1, i));
    setHi(n);
    setKb(true);
    const el = menu.current?.querySelectorAll<HTMLElement>("[role=option]")[n];
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  };
  const onMenuKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === "ArrowDown") move(hi + 1);
    else if (k === "ArrowUp") move(hi - 1);
    else if (k === "Home") move(0);
    else if (k === "End") move(options.length - 1);
    else if (k === "Enter" || k === " ") {
      if (options[hi]) onChange(options[hi].id);
      close();
    } else if (k === "Tab") close();
    else if (k.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // Harfle atlama: hızlı yazılan harfler birleşir, aynı harf tekrarlanınca sıradakine geçer
      const now = Date.now();
      const t = typed.current;
      t.text = now - t.at < 700 ? t.text + k.toLocaleLowerCase(locale()) : k.toLocaleLowerCase(locale());
      t.at = now;
      const same = [...t.text].every((c) => c === t.text[0]);
      const q = same ? t.text[0] : t.text;
      const start = same ? hi + 1 : hi;
      for (let j = 0; j < options.length; j++) {
        const idx = (start + j) % options.length;
        if (options[idx].label.toLocaleLowerCase(locale()).startsWith(q)) {
          move(idx);
          break;
        }
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <button
        ref={button}
        data-dropdown
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="listbox"
        // detail 0: Enter / Boşluk ile basıldı
        onClick={(e) => show(!open, e.detail === 0)}
        onKeyDown={(e) => {
          if (open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
          e.preventDefault();
          show(true, true);
        }}
        className="flex min-w-0 items-center gap-1 rounded-full bg-well py-0.5 pl-2.5 pr-1.5 text-[11px] font-medium text-label transition-colors hover:bg-well-hi"
        style={{ maxWidth }}
      >
        <span className="min-w-0 truncate">{current?.label ?? tt("Seç")}</span>
        <ChevronDown size={11} strokeWidth={2.6} className={`shrink-0 text-label-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              ref={menu}
              role="listbox"
              aria-label={label}
              onKeyDown={onMenuKey}
              className="fixed z-[100] overflow-y-auto rounded-row border border-white/10 p-1 shadow-[0_12px_30px_-8px_rgba(0,0,0,0.9)]"
              style={{ left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.maxHeight, background: "#161618" }}
              initial={{ opacity: 0, scale: 0.96, y: -4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.1 } }}
              transition={{ duration: 0.14 }}
            >
              {options.map((o, i) => {
                const sel = o.id === value;
                const lit = kb && i === hi;
                return (
                  <button
                    key={String(o.id)}
                    role="option"
                    aria-selected={sel}
                    tabIndex={i === hi ? 0 : -1}
                    data-selected={sel || undefined}
                    onClick={() => {
                      onChange(o.id);
                      close();
                    }}
                    className="flex w-full items-center gap-1.5 rounded-badge px-2 py-[5px] text-left text-[11.5px] outline-none transition-colors hover:bg-well-hi focus-visible:outline-none!"
                    // Genel odak halkası yerine satırın kendi 1px iç çizgisi (lit)
                    style={{
                      ...(sel ? { color: tintText(color), background: tintBg(color, 12) } : { color: "var(--color-label-2)" }),
                      ...(lit ? { background: tintBg(color, sel ? 16 : 8), boxShadow: `inset 0 0 0 1px ${tintBg(color, 40)}` } : {}),
                    }}
                  >
                    <span className="min-w-0 flex-1">{o.label}</span>
                    {sel && <Check size={12} strokeWidth={2.6} className="shrink-0" />}
                  </button>
                );
              })}
              {kb && <p className="mt-1 border-t border-white/[0.06] px-2 pb-0.5 pt-1 text-[9.5px] text-label-3">{tt("↑↓ seç · Enter")}</p>}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
