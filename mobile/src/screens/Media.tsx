import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Music2, Pause, Play, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from "lucide-react";
import { getMedia, mediaAction, mediaArt, type MediaState, type Pairing } from "../lib/pc";
import { ChipNook, errText, TopBar, useBackButton, useToast } from "../ui";

const PINK = "#ff5c8a";

function mmss(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Medya: PC'de çalan (Spotify, YouTube…), oynat/duraklat/geç ve PC'nin ses seviyesi */
export function MediaScreen({ pairing, onBack }: { pairing: Pairing; onBack: () => void }) {
  useBackButton(onBack);
  const [toast, say] = useToast();
  const [state, setState] = useState<MediaState | null>(null);
  const [art, setArt] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const fetchedAt = useRef(Date.now());
  const artKey = useRef("");
  // Kaydırıcı sürüklenirken gelen yanıt değeri geri itmesin
  const [dragVol, setDragVol] = useState<number | null>(null);
  const volTimer = useRef(0);

  const refresh = async () => {
    try {
      const s = await getMedia(pairing);
      fetchedAt.current = Date.now();
      setState(s);
      const m = s.media;
      if (m?.hasArt && m.trackKey !== artKey.current) {
        artKey.current = m.trackKey;
        mediaArt(pairing)
          .then((u) =>
            setArt((old) => {
              if (old) URL.revokeObjectURL(old);
              return u;
            }),
          )
          .catch(() => {});
      } else if (!m?.hasArt && m?.trackKey !== artKey.current) {
        artKey.current = m?.trackKey ?? "";
        setArt(null);
      }
    } catch (e) {
      say(errText(e));
    }
  };

  useEffect(() => {
    void refresh();
    const poll = window.setInterval(() => void refresh(), 2000);
    const tick = window.setInterval(() => setNow(Date.now()), 500);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairing]);

  const act = async (body: Parameters<typeof mediaAction>[1]) => {
    try {
      await mediaAction(pairing, body);
      window.setTimeout(() => void refresh(), 350);
    } catch (e) {
      say(errText(e));
    }
  };

  const m = state?.media;
  const pos = m ? Math.min(m.durationMs || Infinity, m.positionMs + (m.playing ? now - fetchedAt.current : 0)) : 0;
  // Sürüklenen konum (0–1)
  const [dragPos, setDragPos] = useState<number | null>(null);
  const shown = m && dragPos !== null ? dragPos * m.durationMs : pos;
  const vol = dragVol ?? state?.volume ?? null;
  const VolIcon = state?.muted || vol === 0 ? VolumeX : (vol ?? 0) < 0.5 ? Volume1 : Volume2;

  const setVolume = (v: number) => {
    setDragVol(v);
    window.clearTimeout(volTimer.current);
    // Sürüklerken her adımda değil, kısa aralıklarla gönder
    volTimer.current = window.setTimeout(() => {
      void mediaAction(pairing, { volume: v })
        .catch((e) => say(errText(e)))
        .finally(() => window.setTimeout(() => setDragVol(null), 600));
    }, 120);
  };

  return (
    <div className="safe relative flex min-h-screen flex-col gap-5 overflow-hidden px-4">
      {/* Arka plan: bulanık kapak (yoksa medyanın renginde yumuşak bir degrade) */}
      <div className="pointer-events-none fixed inset-0 -z-0">
        {art ? (
          <img src={art} alt="" className="h-full w-full scale-125 object-cover opacity-55 blur-[48px]" />
        ) : (
          <div className="h-full w-full" style={{ background: `radial-gradient(90% 55% at 50% 22%, color-mix(in srgb, ${PINK} 26%, transparent), color-mix(in srgb, #8f6bff 12%, transparent) 55%, transparent 80%)` }} />
        )}
        <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgb(0 0 0 / 0.15), rgb(0 0 0 / 0.55) 55%, #000 100%)" }} />
      </div>

      <div className="relative">
        <TopBar title="Medya" nook="media" onBack={() => history.back()} />
      </div>

      <div className="relative flex flex-1 flex-col items-center justify-center gap-6">
        <div className="relative aspect-square w-full max-w-[300px] overflow-hidden rounded-[28px] bg-card" style={{ boxShadow: "0 24px 48px -16px rgb(0 0 0 / 0.75)" }}>
          {art ? (
            <img src={art} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-label-3">
              <Music2 size={64} strokeWidth={1.4} />
            </div>
          )}
        </div>

        <div className="flex w-full max-w-[340px] items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-round text-[22px] font-extrabold">{m?.title || "Çalan bir şey yok"}</p>
            <p className="mt-1 truncate text-[14.5px] text-label-2">{m ? [m.artist, m.app].filter(Boolean).join(" · ") : "PC'de bir şey çalınca burada görünür."}</p>
          </div>
          {/* Çalarken müziğe sallanan küçük Nook */}
          <motion.span
            className="shrink-0"
            animate={m?.playing ? { rotate: [-9, 9, -9], y: [0, -3, 0, -3, 0] } : { rotate: 0, y: 0 }}
            transition={m?.playing ? { duration: 1.1, repeat: Infinity, ease: "easeInOut" } : { duration: 0.3 }}
          >
            <ChipNook id="media" size={40} expression={m?.playing ? "happy" : "idle"} />
          </motion.span>
        </div>

        {m && m.durationMs > 0 && (
          <div className="w-full max-w-[340px]">
            {/* Dokun ya da sürükle: şarkı o ana sarılır */}
            <Track
              value={shown / m.durationMs}
              dragging={dragPos !== null}
              onDrag={setDragPos}
              onDrop={(f) => void act({ seek: Math.round(f * m.durationMs) }).finally(() => window.setTimeout(() => setDragPos(null), 400))}
              onCancel={() => setDragPos(null)}
              label="Şarkının konumu"
            />
            <div className="mt-1.5 flex justify-between font-mono text-[11.5px] tabular-nums text-label-3">
              <span>{mmss(shown)}</span>
              <span>{mmss(m.durationMs)}</span>
            </div>
          </div>
        )}

        <div className="flex items-center gap-7">
          <motion.button whileTap={{ scale: 0.88 }} disabled={!m} onClick={() => void act({ action: "prev" })} className="flex h-14 w-14 items-center justify-center rounded-full text-label disabled:opacity-40">
            <SkipBack size={26} fill="currentColor" />
          </motion.button>
          <motion.button
            whileTap={{ scale: 0.9 }}
            disabled={!m}
            onClick={() => void act({ action: "toggle" })}
            className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-label text-[#111] disabled:opacity-40"
          >
            {m?.playing ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" className="ml-1" />}
          </motion.button>
          <motion.button whileTap={{ scale: 0.88 }} disabled={!m} onClick={() => void act({ action: "next" })} className="flex h-14 w-14 items-center justify-center rounded-full text-label disabled:opacity-40">
            <SkipForward size={26} fill="currentColor" />
          </motion.button>
        </div>
      </div>

      {vol !== null && (
        <div className="relative mb-2 flex items-center gap-3 rounded-3xl border border-edge bg-black/35 px-4 py-3.5 backdrop-blur-md">
          <button onClick={() => void act({ muted: !state?.muted })} className="text-label-2">
            <VolIcon size={22} />
          </button>
          <div className="min-w-0 flex-1">
            <Track value={vol} dragging={dragVol !== null} onDrag={setVolume} onDrop={setVolume} onCancel={() => {}} label="Ses" thick />
          </div>
          <span className="w-10 text-right font-mono text-[13px] tabular-nums text-label-2">%{Math.round(vol * 100)}</span>
        </div>
      )}
      {toast}
    </div>
  );
}

/**
 * Kalın çubuk, yuvarlak tutamaç: dokunulan yere atlar, sürüklenince izler (parmakla rahat tutulsun diye
 * dokunma alanı çubuktan geniş). Klavyeyle ok tuşları da çalışır.
 */
function Track({
  value,
  dragging,
  onDrag,
  onDrop,
  onCancel,
  label,
  thick,
}: {
  value: number;
  dragging: boolean;
  onDrag: (f: number) => void;
  onDrop: (f: number) => void;
  onCancel: () => void;
  label: string;
  thick?: boolean;
}) {
  const v = Math.min(1, Math.max(0, value));
  const frac = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  const h = thick ? 8 : dragging ? 8 : 6;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v * 100)}
      className="relative -my-3 touch-none py-3 outline-none"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        onDrag(frac(e));
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && onDrag(frac(e))}
      onPointerUp={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        onDrop(frac(e));
      }}
      onPointerCancel={onCancel}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") onDrop(Math.min(1, Math.max(0, v + (e.key === "ArrowRight" ? 0.05 : -0.05))));
      }}
    >
      <div className="relative rounded-full bg-white/18 transition-[height]" style={{ height: h }}>
        <div className="h-full rounded-full bg-white/90" style={{ width: `${v * 100}%` }} />
        <span
          className="absolute top-1/2 rounded-full bg-white shadow-[0_2px_8px_rgb(0_0_0/0.5)] transition-[width,height]"
          style={{ left: `${v * 100}%`, width: dragging ? 20 : 16, height: dragging ? 20 : 16, transform: "translate(-50%, -50%)" }}
        />
      </div>
    </div>
  );
}
