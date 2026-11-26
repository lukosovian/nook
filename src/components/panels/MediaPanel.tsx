import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useAnimationFrame } from "motion/react";
import { Headphones, MicVocal, RotateCcw, Speaker, Volume1, VolumeX } from "lucide-react";
import { lineAt, lyricOffset, shiftLyrics, useLyrics } from "../../lib/lyrics";
import { mediaControl, mediaSeek, mixerList, mixerOutput, mixerSet, quickState, type AppVolume, type AudioOutput, type MediaAction } from "../../lib/bridge";
import { appName, formatTime, livePosition } from "../../lib/media";
import { spring } from "../../lib/motion";
import { useNook, type NowPlaying } from "../../store/nook";
import { Equalizer } from "../media/Equalizer";
import { NextGlyph, PauseGlyph, PlayGlyph, PrevGlyph } from "../ui/glyphs";
import { ACCENT, EmptyState, MiniNook, tintBg, tintText } from "../ui/primitives";
import { pct, tt, dec } from "../../lib/i18n";

export function MediaPanel() {
  const media = useNook((s) => s.media);
  const lyricsOn = useNook((s) => s.settings.lyrics);
  if (!media) return <EmptyState title={tt("Sessizlik")} hint={tt("Spotify, YouTube ya da başka bir oynatıcı başlat")} color={ACCENT.pink} />;
  if (lyricsOn) return <LyricsLayout media={media} />;

  return (
    <div className="relative flex h-full items-center gap-4">
      {/* Kapaktan gelen bulanık renk bütün kartı boyar; sağa doğru koyulaşır ki yazılar okunsun */}
      <AnimatePresence initial={false}>
        {media.artwork && (
          <motion.img
            key={media.trackKey}
            src={media.artwork}
            alt=""
            aria-hidden
            className="pointer-events-none absolute -inset-3 h-[calc(100%+24px)] w-[calc(100%+24px)] max-w-none object-cover blur-[38px] saturate-150"
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.42 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.7 }}
          />
        )}
      </AnimatePresence>
      <div className="pointer-events-none absolute -inset-3" style={{ background: "linear-gradient(100deg, rgb(0 0 0 / 0.05) 20%, rgb(0 0 0 / 0.55) 75%)" }} />

      <motion.div
        className="relative flex aspect-square h-[min(100%,156px)] shrink-0 items-center justify-center overflow-hidden rounded-[22px] bg-well shadow-[0_18px_36px_-12px_rgba(0,0,0,0.95)] ring-1 ring-white/10"
        animate={{ scale: media.playing ? 1 : 0.9, opacity: media.playing ? 1 : 0.8 }}
        transition={{ type: "spring", stiffness: 260, damping: 22 }}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          {media.artwork ? (
            <motion.img
              key={media.trackKey}
              src={media.artwork}
              alt=""
              draggable={false}
              className="h-full w-full object-cover"
              initial={{ opacity: 0, scale: 1.12 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.4 }}
            />
          ) : (
            <MiniNook key="none" color={ACCENT.pink} size={44} eyes="happy" />
          )}
        </AnimatePresence>
        {/* Cam parıltısı */}
        <span className="pointer-events-none absolute inset-0 rounded-[22px]" style={{ background: "linear-gradient(155deg, rgb(255 255 255 / 0.16) 0%, transparent 38%)" }} />
      </motion.div>

      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1.5">
          <span className="flex items-center gap-1.5 rounded-full bg-black/35 px-2 py-[2px] text-[9.5px] font-bold" style={{ color: tintText(ACCENT.pink) }}>
            <Equalizer playing={media.playing} height={8} />
            {appName(media.app)}
          </span>
          {media.album && media.album !== media.title && (
            <span className="min-w-0 truncate rounded-full bg-black/30 px-2 py-[2px] text-[9.5px] font-medium text-label-2" title={media.album}>
              {media.album}
            </span>
          )}
          <LyricsToggle on={false} />
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={media.trackKey}
            className="mt-2"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
          >
            <p className="truncate font-display text-[18px] font-semibold leading-tight tracking-tight text-label" title={media.title}>
              {media.title}
            </p>
            <p className="mt-0.5 truncate text-[12.5px] text-label-2" title={media.artist}>
              {media.artist || media.album || " "}
            </p>
          </motion.div>
        </AnimatePresence>
        {media.durationMs > 0 && <Progress media={media} />}
        <Controls playing={media.playing} />
        <AppVolumeRow app={media.app} />
      </div>
    </div>
  );
}

const plain = (x: string) => x.toLowerCase().replace(/\.exe$/, "").replace(/[^a-z0-9]/g, "");

/** Çalan uygulamanın ses oturumu (Uygulama sesi listesinden, ada göre); bulunamazsa null */
function sessionOf(apps: AppVolume[], app: string): AppVolume | null {
  const want = [plain(appName(app)), plain(app.split(/[!\\/]/).pop() ?? "")].filter((w) => w.length >= 3);
  const names = (a: AppVolume) => [plain(a.name), plain(a.key.split(/[\\/]/).pop() ?? "")].filter((n) => n.length >= 3);
  const list = apps.filter((a) => a.key !== "system");
  return list.find((a) => names(a).some((n) => want.includes(n))) ?? list.find((a) => names(a).some((n) => want.some((w) => n.includes(w) || w.includes(n)))) ?? null;
}

/**
 * Yalnızca çalan uygulamanın sesi: ince kaydırıcı ve çıkış çipi (Kulaklık/Hoparlör; tıklayınca sıradaki).
 * Panel açılınca ve açıkken 5 sn'de bir okunur; uygulamanın ses oturumu bulunamazsa satır hiç görünmez.
 */
function AppVolumeRow({ app }: { app: string }) {
  const [session, setSession] = useState<AppVolume | null>(null);
  const [outputs, setOutputs] = useState<AudioOutput[]>([]);
  // Kaydırırken tazeleme değeri geri itmesin
  const dragging = useRef(false);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (dragging.current) return;
      void mixerList()
        .then((l) => alive && !dragging.current && setSession(sessionOf(l, app)))
        .catch(() => {});
      void quickState()
        .then((q) => alive && q && setOutputs(q.outputs))
        .catch(() => {});
    };
    load();
    const t = window.setInterval(load, 5000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [app]);
  if (!session) return null;

  const level = Math.round((session.muted ? 0 : session.volume) * 100);
  const out = (session.output ? outputs.find((o) => o.id === session.output) : null) ?? outputs.find((o) => o.default) ?? null;
  const cycle = () => {
    const ring: (string | null)[] = [null, ...outputs.map((o) => o.id)];
    const next = ring[(ring.indexOf(session.output ?? null) + 1) % ring.length];
    setSession({ ...session, output: next });
    void mixerOutput(session.key, next).catch(() => {});
  };
  const OutIcon = out?.headphone ? Headphones : Speaker;
  return (
    <div className="mt-1.5 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
      <button
        onClick={() => {
          setSession({ ...session, muted: !session.muted });
          void mixerSet(session.key, undefined, !session.muted).catch(() => {});
        }}
        title={session.muted ? tt("Sesi aç") : tt("Sessize al")}
        aria-label={session.muted ? tt("Sesi aç") : tt("Sessize al")}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full hover:bg-white/[0.1]"
        style={{ color: session.muted ? tintText(ACCENT.red) : "var(--color-label-2)" }}
      >
        {session.muted ? <VolumeX size={12} /> : <Volume1 size={12} />}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        value={level}
        aria-label={tt("{0} sesi", appName(app))}
        title={tt("{0} sesi", appName(app))}
        onPointerDown={() => (dragging.current = true)}
        onPointerUp={() => (dragging.current = false)}
        onChange={(e) => {
          const v = Number(e.target.value) / 100;
          void mixerSet(session.key, v, session.muted && v > 0 ? false : undefined).catch(() => {});
          setSession({ ...session, volume: v, muted: false });
        }}
        className="h-1 min-w-0 flex-1"
        style={{ accentColor: ACCENT.pink }}
      />
      <span className="w-[30px] shrink-0 text-right text-[10px] font-medium tabular-nums text-label-3">{pct(level)}</span>
      {out && (
        <button
          onClick={outputs.length > 1 ? cycle : undefined}
          title={outputs.length > 1 ? tt("Çıkış: {0}\nTıkla: sıradaki", out.name) : tt("Çıkış: {0}", out.name)}
          className={`flex h-5 max-w-[120px] shrink-0 items-center gap-1 rounded-full bg-black/35 px-2 text-[9.5px] font-medium text-label-2 ${outputs.length > 1 ? "hover:text-label" : "cursor-default"}`}
        >
          <OutIcon size={10} strokeWidth={2.4} className="shrink-0" />
          <span className="truncate">{out.headphone ? tt("Kulaklık") : tt("Hoparlör")}</span>
        </button>
      )}
    </div>
  );
}

/** Sözler açık/kapalı (ilk açılışta lrclib'e gidileceği söylenir) */
function LyricsToggle({ on }: { on: boolean }) {
  return (
    <button
      onClick={() => useNook.getState().updateSettings({ lyrics: !on })}
      title={on ? tt("Sözleri kapat") : tt("Şarkı sözlerini göster (lrclib.net'ten; şarkı adı ve sanatçı oraya gönderilir)")}
      className="ml-auto flex items-center gap-1 rounded-full border px-2 py-[2px] text-[10px] font-medium"
      style={on ? { background: tintBg(ACCENT.pink, 18), borderColor: tintBg(ACCENT.pink, 45), color: tintText(ACCENT.pink) } : { background: "rgb(255 255 255 / 0.04)", borderColor: "rgb(255 255 255 / 0.08)", color: "var(--color-label-2)" }}
    >
      <MicVocal size={10} strokeWidth={2.4} />
      {tt("Sözler")}
    </button>
  );
}

/** Sözler açıkken: üstte küçük kapak ve ad, ortada akan sözler, altta ilerleme ve kontroller */
function LyricsLayout({ media }: { media: NowPlaying }) {
  return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="h-[40px] w-[40px] shrink-0 overflow-hidden rounded-[10px] bg-well">
          {media.artwork ? <img src={media.artwork} alt="" draggable={false} className="h-full w-full object-cover" /> : <MiniNook color={ACCENT.pink} size={24} eyes="happy" />}
        </div>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate font-display text-[13px] font-medium text-label" title={media.title}>{media.title}</p>
          <p className="truncate text-[11px] text-label-2">{media.artist || appName(media.app)}</p>
        </div>
        <LyricsToggle on />
      </div>
      <LyricsView media={media} />
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">{media.durationMs > 0 && <Progress media={media} />}</div>
        <Controls playing={media.playing} compact />
      </div>
    </div>
  );
}

/** Zaman damgalı sözler: şu anki satır ortada ve parlak; kayma çubuğu sözlerin üstüne gelince altta açılır */
function LyricsView({ media }: { media: NowPlaying }) {
  const { lyrics, loading, key, retry } = useLyrics();
  const box = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(-1);
  const latest = useRef(media);
  latest.current = media;
  const lines = lyrics?.kind === "synced" ? lyrics.lines : null;
  // Kaydırma düğmesine basınca ortada kısa bir "kaydırıldı"
  const [shifted, setShifted] = useState(0);
  useEffect(() => {
    if (!shifted) return;
    const t = window.setTimeout(() => setShifted(0), 900);
    return () => window.clearTimeout(t);
  }, [shifted]);
  const shift = (ms: number) => {
    shiftLyrics(key, ms);
    setShifted(Date.now());
  };

  useEffect(() => {
    if (!lines) return;
    const tick = () => setIdx(lineAt(lines, livePosition(latest.current) + lyricOffset(key)));
    tick();
    const t = window.setInterval(tick, 150);
    return () => window.clearInterval(t);
  }, [lines, key]);

  // Şu anki satırı kutunun ortasına kaydır (ilk konum anında, sonrası yumuşak)
  const placed = useRef(false);
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-l="${idx}"]`);
    const b = box.current;
    if (!el || !b) return;
    // offsetTop/clientHeight: panel CSS zoom'la ölçeklendiğinden getBoundingClientRect ile karıştırılmaz
    const top = el.offsetTop - b.clientHeight / 2 + el.offsetHeight / 2;
    b.scrollTo({ top, behavior: placed.current ? "smooth" : "auto" });
    placed.current = true;
  }, [idx]);

  const msg = (text: string, action?: React.ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded-[14px] bg-well text-[11.5px] text-label-3">
      {text}
      {action}
    </div>
  );
  if (loading && !lyrics) return msg(tt("Sözler aranıyor…"));
  if (!lyrics || lyrics.kind === "none")
    return msg(
      tt("Bu şarkının sözü bulunamadı"),
      <button onClick={retry} className="rounded-full bg-white/[0.06] px-2.5 py-[2px] text-[10.5px] text-label-2 hover:text-label">
        {tt("Yeniden dene")}
      </button>,
    );
  if (lyrics.kind === "instrumental") return msg(tt("Enstrümantal ♪"));
  if (lyrics.kind === "plain")
    return (
      <div className="min-h-0 flex-1 overflow-y-auto whitespace-pre-line rounded-[14px] bg-well px-3 py-2 text-[12px] leading-relaxed text-label-2" title={tt("Bu şarkının sözlerinde zamanlama yok")}>
        {lyrics.text}
      </div>
    );

  const off = lyricOffset(key);
  return (
    <div className="group relative min-h-0 flex-1 overflow-hidden rounded-[14px] bg-well">
      <div ref={box} className="no-scrollbar relative h-full overflow-y-auto px-3" style={{ maskImage: "linear-gradient(transparent, black 30%, black 70%, transparent)" }}>
        {/* Boşluk kutunun yüksekliğine göre: yüzde padding genişliğe göre hesaplanıp kutuyu taşırıyordu */}
        <div aria-hidden className="h-1/2" />
        {lines!.map((l, k) => (
          <p
            key={k}
            data-l={k}
            className="origin-left py-[3px] font-display font-semibold leading-snug transition-all duration-300"
            style={{
              fontSize: 14,
              opacity: k === idx ? 1 : Math.abs(k - idx) === 1 ? 0.45 : 0.22,
              transform: `scale(${k === idx ? 1.04 : 0.95})`,
              color: k === idx ? tintText(ACCENT.pink) : "var(--color-label-2)",
              textShadow: k === idx ? `0 0 14px ${tintBg(ACCENT.pink, 60)}` : undefined,
            }}
          >
            {l.text || "♪"}
          </p>
        ))}
        <div aria-hidden className="h-1/2" />
      </div>
      <div
        className={`absolute inset-x-1.5 bottom-1.5 flex h-[22px] items-center justify-between rounded-full px-1 text-[9.5px] tabular-nums transition-opacity duration-200 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 ${shifted ? "opacity-100" : "pointer-events-none opacity-0"}`}
        style={{ background: `color-mix(in srgb, ${ACCENT.pink} 14%, rgb(0 0 0 / 0.75))`, color: tintText(ACCENT.pink) }}
      >
        <button onClick={() => shift(-500)} title={tt("Sözler geç kalıyor: geri al")} className="rounded-full px-1.5 opacity-80 hover:opacity-100">‹ {tt("−{0} sn", dec(0.5))}</button>
        {shifted ? (
          <span className="font-semibold">{tt("kaydırıldı")}</span>
        ) : off !== 0 ? (
          <button onClick={() => shift(0)} title={tt("Kaymayı sıfırla")} className="flex items-center gap-1 rounded-full px-1 font-semibold">
            {tt("Sözler")} · {tt("{0} sn", `${off > 0 ? "+" : ""}${dec(off / 1000)}`)}
            <RotateCcw size={8} strokeWidth={2.6} />
          </button>
        ) : (
          <span className="font-semibold">{tt("Sözler")} · {tt("senkron")}</span>
        )}
        <button onClick={() => shift(500)} title={tt("Sözler erken akıyor: ileri al")} className="rounded-full px-1.5 opacity-80 hover:opacity-100">{tt("+{0} sn", dec(0.5))} ›</button>
      </div>
      <span className="absolute left-2 top-1 text-[8.5px] text-label-3/70">lrclib.net</span>
    </div>
  );
}

/**
 * İlerleme çubuğu: React render'ı yok, her karede doğrudan DOM'a yazar. Tıklayınca ya da sürükleyince
 * şarkı o ana sarılır (sürüklerken süre yazısı gideceği yeri gösterir).
 */
function Progress({ media }: { media: NowPlaying }) {
  const track = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLSpanElement>(null);
  const remaining = useRef<HTMLSpanElement>(null);
  const lastText = useRef("");
  const latest = useRef(media);
  latest.current = media;
  /** Sürüklenen konum (0–1); bırakılınca sarılır */
  const drag = useRef<number | null>(null);
  const [active, setActive] = useState(false);

  useAnimationFrame(() => {
    const m = latest.current;
    const pos = drag.current !== null ? drag.current * m.durationMs : livePosition(m);
    if (fill.current) fill.current.style.transform = `scaleX(${pos / m.durationMs})`;
    const text = formatTime(pos);
    if (text !== lastText.current) {
      lastText.current = text;
      if (current.current) current.current.textContent = text;
      if (remaining.current) remaining.current.textContent = `-${formatTime(m.durationMs - pos)}`;
    }
  });

  const frac = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - r.left) / r.width));
  };
  const seek = (f: number) => {
    const m = latest.current;
    const ms = f * m.durationMs;
    // Hemen oraya geçsin; uygulamanın yeni konumu birazdan gelir
    useNook.setState((s) => (s.media ? { media: { ...s.media, positionMs: ms, at: performance.now() } } : {}));
    mediaSeek(ms).catch((e) => useNook.getState().pushToast({ kind: "play", title: tt("Sarılamadı"), detail: String(e), ms: 3500 }));
  };

  return (
    <div className="mt-2.5">
      <div
        ref={track}
        className="-my-1.5 cursor-pointer py-1.5"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = frac(e.clientX);
          setActive(true);
        }}
        onPointerMove={(e) => {
          if (drag.current !== null) drag.current = frac(e.clientX);
        }}
        onPointerUp={(e) => {
          if (drag.current === null) return;
          const f = frac(e.clientX);
          drag.current = null;
          setActive(false);
          seek(f);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setActive(false);
        }}
      >
        <div className={`overflow-hidden rounded-full bg-white/[0.12] transition-[height] ${active ? "h-[7px]" : "h-[4px]"}`}>
          <div
            ref={fill}
            className="h-full origin-left rounded-full"
            style={{ transform: "scaleX(0)", background: `linear-gradient(90deg, ${ACCENT.pink}, color-mix(in srgb, ${ACCENT.pink} 50%, white))`, boxShadow: `0 0 10px ${ACCENT.pink}` }}
          />
        </div>
      </div>
      <div className="mt-1 flex justify-between text-[10px] font-medium tabular-nums text-label-3">
        <span ref={current}>0:00</span>
        <span ref={remaining}>-{formatTime(media.durationMs)}</span>
      </div>
    </div>
  );
}

function Controls({ playing, compact }: { playing: boolean; compact?: boolean }) {
  const setPlaying = useNook((s) => s.setPlaying);
  const send = (action: MediaAction) => {
    if (action === "toggle") setPlaying(!playing);
    void mediaControl(action).catch(() => {});
  };

  return (
    <div className={`flex items-center justify-center ${compact ? "gap-2" : "mt-1.5 gap-5"}`}>
      <ControlButton label={tt("Önceki")} onClick={() => send("prev")}>
        <PrevGlyph size={17} />
      </ControlButton>
      <PlayButton playing={playing} onClick={() => send("toggle")} />
      <ControlButton label={tt("Sonraki")} onClick={() => send("next")}>
        <NextGlyph size={17} />
      </ControlButton>
    </div>
  );
}

/** Ortadaki büyük düğme: beyaz daire, siyah simge; çalarken çevresinde yavaşça nefes alan pembe hale */
function PlayButton({ playing, onClick }: { playing: boolean; onClick: () => void }) {
  return (
    <motion.button
      aria-label={playing ? tt("Duraklat") : tt("Oynat")}
      title={playing ? tt("Duraklat") : tt("Oynat")}
      onClick={onClick}
      whileHover={{ scale: 1.06 }}
      whileTap={{ scale: 0.88 }}
      transition={spring.pop}
      className="relative flex h-[44px] w-[44px] items-center justify-center rounded-full bg-white text-black shadow-[0_8px_22px_-6px_rgba(0,0,0,0.9)]"
    >
      {playing && (
        <motion.span
          className="pointer-events-none absolute -inset-[5px] rounded-full"
          style={{ border: `1.5px solid ${ACCENT.pink}` }}
          initial={{ opacity: 0 }}
          animate={{ opacity: [0.55, 0.15, 0.55], scale: [1, 1.08, 1] }}
          transition={{ duration: 2.4, repeat: Infinity, ease: "easeInOut" }}
        />
      )}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={playing ? "pause" : "play"}
          initial={{ scale: 0.3, opacity: 0, rotate: -40 }}
          animate={{ scale: 1, opacity: 1, rotate: 0 }}
          exit={{ scale: 0.3, opacity: 0, rotate: 40 }}
          transition={spring.pop}
          className="flex"
          // PlayGlyph's path already sits ~2px right of its box; nudge back so the triangle looks centred.
          style={{ marginLeft: playing ? 0 : -1 }}
        >
          {playing ? <PauseGlyph size={19} /> : <PlayGlyph size={19} />}
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}

function ControlButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <motion.button
      aria-label={label}
      title={label}
      onClick={onClick}
      whileHover={{ scale: 1.1 }}
      whileTap={{ scale: 0.82 }}
      transition={spring.pop}
      className="flex h-9 w-9 items-center justify-center rounded-full text-label transition-colors hover:bg-white/[0.1]"
    >
      {children}
    </motion.button>
  );
}
