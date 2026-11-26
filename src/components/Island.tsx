import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { normalizeColor, normalizeLook } from "../lib/look";
import { SPAN, useBodyImage, useContentBox, type ContentBox } from "../lib/nook3d";
import { AnimatePresence, motion, useAnimationControls, type TargetAndTransition } from "motion/react";
import { playAntic } from "../hooks/useAntics";
import { CHEW_MS } from "../hooks/useFeeding";
import { useHitRect } from "../hooks/useHitRect";
import { boostFrames, calmFrames } from "../lib/frameCap";
import { holdsOnHover, useIslandMode } from "../hooks/useIslandMode";
import { useArgusCard } from "../lib/argus";
import { useSoundCard } from "../lib/soundCard";
import { clearBackground, isPrimary } from "../lib/bridge";
import { FACE, ISLAND, ISLAND_TOP, mascotPose, tourPose, viewOf } from "../lib/layout";
import { spring } from "../lib/motion";
import { startTour } from "../lib/tour";
import { exitBig } from "../lib/big";
import { useExpanded } from "../hooks/useExpanded";
import { expressionOf, statusOf, useNook, type Mood, type Outing } from "../store/nook";
import { Nook, STATUS_COLOR } from "./mascot/Nook";
import { AlarmView } from "./overlays/AlarmView";
import { GuardView } from "./overlays/GuardView";
import { GateView } from "./overlays/GateView";
import { Dangle } from "./outings/Dangle";
import { Fishing } from "./outings/Fishing";
import { ContextMenu } from "./overlays/ContextMenu";
import { DownloadMini } from "./overlays/DownloadMini";
import { EventMini, StopwatchMini } from "./overlays/TimeMini";
import { ClaudeCapsule, UpdateCapsule, FishCapsule, FocusCapsule, InfoCapsule, MusicCapsule, OfflineCapsule, SleepCapsule, SplitBubble, TAB_OF, useCapsule } from "./overlays/Capsules";
import { Campfire } from "./outings/Campfire";
import { ListenMini } from "./overlays/ListenMini";
import { MoveFx } from "./overlays/MoveFx";
import { moveTarget } from "../lib/moveFx";
import { birthMotion, Intro, INTRO_ANTIC, introKind, introMs } from "./overlays/Intro";
import { OsdView } from "./overlays/OsdView";
import { PrivacyDots } from "./overlays/PrivacyDots";
import { ReminderView } from "./overlays/ReminderView";
import { DayClose } from "./brief/DayClose";
import { ClaudeView } from "./overlays/ClaudeView";
import { HumView, HumWave } from "./overlays/HumView";
import { ToastView } from "./overlays/ToastView";
import { UndoBar } from "./overlays/UndoBar";
import { SnippetPicker } from "./overlays/SnippetPicker";
import { Panels } from "./panels/Panels";
import { useHeroRows } from "./panels/Frame";
import { IslandAtmosphere } from "./atmosphere/IslandAtmosphere";

// Seyrek açılan büyük ekranlar ilk gerektiğinde yüklenir (ada açılışına binmesinler)
const Brief = lazy(() => import("./brief/Brief").then((m) => ({ default: m.Brief })));
const SearchPanel = lazy(() => import("./search/SearchPanel").then((m) => ({ default: m.SearchPanel })));
const Tour = lazy(() => import("./tour/TourGate"));

/**
 * Dış gölge yok: şeffaf pencerede yarı saydam siyah, WebView2'nin zemini ara sıra "saydam beyaz"a
 * döndüğünde açık gri bir hare olarak çiziliyordu (adanın arkasında parlama)
 */
const SHADOW = "none";

/** Transform katmanı (layout'tan bağımsız): çiğnerken squash & stretch, açken nefes, ekran değiştirirken kaçış. */
/** Ekran geçiş efektlerinden kalabilecek dönüş/kayma/renk izlerini sıfırlar */
const CLEAN = { x: 0, rotate: 0, skewX: 0, filter: "none" };

function jelly(mood: Mood, away: boolean): TargetAndTransition {
  const pose = jellyPose(mood, away);
  return {
    ...CLEAN,
    ...pose,
    // filter (drop-shadow / brightness / blur) yay ile "none"a enterpole edilemez; anında sıfırlanmalı
    transition: { ...(pose.transition as object), filter: { duration: 0 } },
  };
}

function jellyPose(mood: Mood, away: boolean): TargetAndTransition {
  if (away) {
    return { y: -40, scale: 0.5, opacity: 0, scaleX: 1, scaleY: 1, transition: { duration: 0.22, ease: "easeIn" } };
  }
  switch (mood) {
    case "chewing":
      return {
        y: 0,
        scale: 1,
        opacity: 1,
        scaleX: [1, 1.07, 0.97, 1.03, 1],
        scaleY: [1, 0.9, 1.05, 0.98, 1],
        transition: { duration: CHEW_MS / 1000, ease: "easeInOut" },
      };
    case "hungry":
      // Yalnızca scale döner — sabit opacity tekrarlanırsa tarayıcı onu ekran hızında boşuna çizer
      return {
        y: 0,
        opacity: 1,
        scaleX: 1,
        scaleY: 1,
        scale: [1, 1.025, 1],
        transition: { scale: { duration: 1.1, repeat: Infinity, ease: "easeInOut" }, default: spring.island },
      };
    default:
      return { y: 0, scale: 1, opacity: 1, scaleX: 1, scaleY: 1, transition: spring.island };
  }
}

/** Nook dışarı çıkınca adadaki yeri boşalır: ipe tutunup aşağı iner, kenara kayar ya da zıplayıp gider */
function awayPose(outing: Outing | null): TargetAndTransition {
  switch (outing) {
    case "hang":
      return { x: 0, y: 18, scale: 0.8, opacity: 0, transition: { duration: 0.22, ease: "easeIn" } };
    case "fish":
    case "camp":
      return { x: 0, y: 0, scale: 0.8, opacity: 0, transition: { duration: 0.25, ease: "easeIn" } };
    case "perch":
      return { x: 0, y: [0, -9, 22], scale: [1, 1.12, 0.6], opacity: [1, 1, 0], transition: { duration: 0.45, times: [0, 0.4, 1] } };
    default:
      return { x: 0, y: 0, scale: 1, opacity: 1, transition: spring.stretch };
  }
}

/** Nook'un doğuşu: açılış efektine göre (açılış yoksa ortada "pop") */
const nookBirth = () => birthMotion(useNook.getState().intro ? introKind() : "dust");

/** Kartın yazısı kırpılmasın: metne göre genişler (tuval ile ölçülür), en fazla 580 px (pencere 600) */
const measure = (() => {
  let ctx: CanvasRenderingContext2D | null = null;
  return (text: string, font: string) => {
    ctx ??= document.createElement("canvas").getContext("2d");
    if (!ctx) return text.length * 7.4;
    ctx.font = font;
    return ctx.measureText(text).width;
  };
})();
function toastFit(title?: string, detail?: string, replyable?: boolean, closable?: boolean) {
  if (!title) return ISLAND.toast.width;
  const text = Math.max(measure(title, "500 13px 'Inter Variable', sans-serif"), detail ? measure(detail, "11px 'Inter Variable', sans-serif") : 0);
  // Solda Nook (52) + sağda avatar ve boşluklar (~56); yanıtlanabilir bildirimlerde yanıt kutusu/düğmeleri için ek pay
  // Bildirimlerde kapatma (×) düğmesi için 28 px daha
  const extra = replyable ? 190 : closable ? 88 : 60;
  const minW = replyable ? 440 : ISLAND.toast.width;
  return Math.round(Math.min(580, Math.max(minW, 52 + text + extra)));
}
/** Üstüne gelinince bildirim kartı tam metni sığacak kadar uzar (ToastView'daki line-clamp-2 / line-clamp-6 ile aynı) */
const TOAST_TITLE_LINES = 2;
const TOAST_DETAIL_LINES = 6;
function toastOpenHeight(width: number, title?: string, detail?: string, replyable?: boolean, closable?: boolean) {
  if (!title) return ISLAND.toast.height;
  // Metin alanı: soldaki Nook (52), sağ boşluk (12), avatar (28), aralıklar ve yanıt düğmeleri
  const area = width - 52 - 12 - 28 - 12 - (replyable ? 150 : closable ? 28 : 0);
  // Sözcük kaydırma satırı biraz erken bitirir: %8 pay
  const lines = (w: number, max: number) => Math.min(max, Math.max(1, Math.ceil((w * 1.08) / area)));
  const t = lines(measure(title, "600 13px 'Inter Variable', sans-serif"), TOAST_TITLE_LINES);
  const d = detail ? lines(measure(detail, "11px 'Inter Variable', sans-serif"), TOAST_DETAIL_LINES) : 0;
  return Math.max(ISLAND.toast.height, Math.round(22 + t * 17 + d * 15));
}

/** Alçak hâller (kapalı ada, kapsül, ses göstergesi, kart): Nook'un başı üst kenarda kesilebilir */
const LOW = new Set(["collapsed", "osd", "toast"]);
/** 3B resmin ekrandaki boyu (Nook.tsx'teki IMG ile aynı) */
const IMG = (FACE * SPAN) / 2;
/**
 * Şapka, peruk, ananas yaprağı gibi tepeden taşan görünümlerde Nook'u alçak adanın içine sığdır:
 * gerekirse biraz küçült, dolu kısmı üstte ve altta 2 px pay kalacak şekilde ortala.
 * Düz kürede (ve sığan her görünümde) yeri değişmez.
 */
function fitLow(p: { left: number; top: number; scale: number }, h: number, box: ContentBox | null) {
  if (!box) return p;
  const PAD = 2;
  const cy = p.top + FACE / 2;
  const scale = Math.min(p.scale, (h - PAD * 2) / ((box.bottom - box.top) * IMG));
  const top = cy + (box.top - 0.5) * IMG * scale;
  const bottom = cy + (box.bottom - 0.5) * IMG * scale;
  const shift = top < PAD ? PAD - top : bottom > h - PAD ? h - PAD - bottom : 0;
  return { left: p.left, top: p.top + shift, scale };
}

export function Island() {
  const mode = useIslandMode();
  // Kapalı ada küçük bir çentik: kapanma animasyonu bittikten sonra 30 kare yeter
  useEffect(() => {
    if (mode !== "collapsed") return calmFrames(false);
    const t = window.setTimeout(() => calmFrames(true), 1500);
    return () => window.clearTimeout(t);
  }, [mode]);
  useArgusCard(mode);
  useSoundCard(mode);
  const mood = useNook((s) => s.mood);
  const move = useNook((s) => s.move);
  const expression = useNook(expressionOf);
  const status = useNook(statusOf);
  const media = useNook((s) => s.media);
  const settings = useNook((s) => s.settings);
  const fullscreen = useNook((s) => s.fullscreen);
  // Hum dinlerken ve sonucu gösterirken Nook DJ kulaklığı takar
  const humming = useNook((s) => !!s.hum && isPrimary);
  const humListening = useNook((s) => s.hum?.phase === "listening" && isPrimary);
  // Üst kenardan ayrı bir yere taşındıysa ada çentik değil, dört köşesi yuvarlak bir hap
  const detached = useNook((s) => (s.settings.islandPos?.fy ?? 0) > 0);
  const intro = useNook((s) => s.intro);
  const outing = useNook((s) => s.outing);

  // Açılış: parçacıklar toplanır, Nook doğar ve el sallar. İlk kurulumda ardından tanıtım açılır.
  useEffect(() => {
    if (skipIntro()) {
      useNook.getState().setIntro(false);
      if (isPrimary && !useNook.getState().toured) window.setTimeout(() => void startTour(), 300);
      return;
    }
    if (!useNook.getState().intro) return;
    // Hızlı geçen gemi/parçacıklar 60'lık sınırda yüksek Hz ekranda takılır — açılış boyunca serbest
    boostFrames(true);
    const t = window.setTimeout(() => {
      boostFrames(false);
      useNook.getState().setIntro(false);
      playAntic(INTRO_ANTIC[introKind()]);
      if (isPrimary && !useNook.getState().toured) window.setTimeout(() => void startTour(), 900);
    }, introMs());
    return () => {
      window.clearTimeout(t);
      boostFrames(false);
    };
  }, []);

  const ex = useExpanded();
  const big = mode === "expanded" || mode === "search";
  const shape = big ? { width: ex.width, height: ex.height, radius: ex.radius } : ISLAND[mode];
  // Tam ekran yalnızca ada açıkken: kapanınca (imleç çıkınca, arama/tanıtım/özet açılınca) biter
  const bigOn = useNook((s) => !!s.big);
  useEffect(() => {
    if (bigOn && !big) exitBig();
  }, [bigOn, big]);
  useEffect(() => {
    if (!bigOn) return;
    const key = (e: KeyboardEvent) => {
      // Menü, kısayol kaydı gibi Esc'i kendisi kullananlar tam ekrandan çıkarmasın; yazı alanında Esc önce alandan çıkar
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return t.blur();
      exitBig();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [bigOn]);
  // Tam ekranda pencere bütün ekranı kaplar: ada taşındıysa büyük hâli de Nook'un olduğu yerde açılsın
  // (ekrandan taşmadan), üst ortaya kaçmasın
  const pos = settings.islandPos;
  const liveShift = bigOn && big && pos ? shiftToward(pos, ex.width, ex.height) : null;
  // Küçülürken de (pencere küçülene kadar) yerinde kalsın, üst ortaya sıçramasın
  const [heldShift, setHeldShift] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (liveShift) return setHeldShift(liveShift);
    const t = window.setTimeout(() => setHeldShift(null), 750);
    return () => window.clearTimeout(t);
  }, [liveShift?.x, liveShift?.y]); // eslint-disable-line react-hooks/exhaustive-deps
  const bigShift = liveShift ?? heldShift;
  const playing = !!media?.playing;
  // Görünüm düzenlenirken dans etmesin: seçilen gözler görünsün
  const lookTab = useNook((s) => s.tab === "look");
  // Kapalı ada bir işin kapsülüne dönüşür (müzik, odak, Claude…); iki iş varsa yanda baloncuk
  const cap = useCapsule(mode === "collapsed");
  const toastWidth = useNook((s) => toastFit(s.toasts[0]?.title, s.toasts[0]?.detail, !!(s.toasts[0]?.replyKey || s.toasts[0]?.whatsappChat || s.toasts[0]?.call), s.toasts[0]?.kind === "notify"));
  const toastHeight = useNook((s) => {
    const t = s.toasts[0];
    if (!t || !s.hovered || !holdsOnHover(t)) return ISLAND.toast.height;
    return toastOpenHeight(toastWidth, t.title, t.detail, !!(t.replyKey || t.whatsappChat || t.call), t.kind === "notify");
  });
  const width = cap ? cap.width : mode === "toast" ? toastWidth : shape.width;
  const height = cap ? cap.height : mode === "toast" ? toastHeight : shape.height;
  const radius = cap ? Math.round(cap.height * 0.45) : shape.radius;
  const transition = mode === "feeding" ? spring.stretch : spring.island;
  const view = useNook((s) => viewOf(s.tab, s.searching));
  const heroRows = useHeroRows((s) => s.n);
  const tourStep = useNook((s) => s.tourStep);
  // Tanıtım adımında Nook ortada mı: tembel yüklenen tanıtım bildirir (ilk adım ortada)
  const [tourCentered, setTourCentered] = useState(true);
  const nookLook = humming ? { ...normalizeLook(settings.look), head: "headphones" as const } : normalizeLook(settings.look);
  const nookColor = normalizeColor(settings.faceColor);
  const box = useContentBox(useBodyImage(nookLook, nookColor, 512));
  const pose =
    mode === "tour"
      ? tourPose(tourStep === 0 || tourCentered)
      : cap?.nook
        ? fitLow({ left: cap.nook.x - FACE / 2, top: cap.height / 2 - FACE / 2, scale: cap.nook.scale }, cap.height, box)
        : LOW.has(mode)
          ? fitLow(mascotPose(mode, width, view, ex, heroRows), height, box)
          : mascotPose(mode, width, view, ex, heroRows);

  const ref = useRef<HTMLDivElement>(null);
  useHitRect(ref);
  useSelectHold();

  // Ada küçüldüğünde ya da ekran geçişi bittiğinde şeffaf WebView2 yüzeyini tazele (kenar izi kalmasın)
  useEffect(() => {
    if (mode !== "collapsed" || move) return;
    const t = window.setTimeout(() => void clearBackground().catch(() => {}), 550);
    return () => window.clearTimeout(t);
  }, [mode, move]);

  // Ses/parlaklık her adımda: Nook bara doğru dürtüp (ya da geri çekip) yerine döner
  const nudge = useAnimationControls();
  useEffect(
    () =>
      useNook.subscribe((st, prev) => {
        const o = st.osd;
        if (!o || !o.dir || (prev.osd && prev.osd.value === o.value && prev.osd.muted === o.muted)) return;
        void nudge.start({
          x: o.dir > 0 ? [0, 3, 0] : [0, -2.5, 0],
          scaleX: o.dir > 0 ? [1, 1.08, 1] : [1, 0.94, 1],
          transition: { duration: 0.26, ease: "easeOut" },
        });
      }),
    [nudge],
  );

  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-0 flex justify-center"
      style={{ paddingTop: ISLAND_TOP + (bigShift?.y ?? 0), transform: bigShift?.x ? `translateX(${bigShift.x}px)` : undefined }}
    >
      <AnimatePresence>{move && <MoveFx key={`${move.kind}-${move.phase}`} move={move} />}</AnimatePresence>
      <motion.div
        className="pointer-events-auto"
        style={{ originY: 0 }}
        initial={{ scale: 0.4, opacity: 0 }}
        animate={fullscreen ? jelly(mood, true) : move ? moveTarget(move) : jelly(mood, false)}
      >
        {/* Hum dinlerken adanın kenarında sese duyarlı dalga (adanın arkasında) */}
        <div className="relative">
        <AnimatePresence>{humListening && <HumWave key="humwave" island={ref} detached={detached} />}</AnimatePresence>
        {/* Bölünmüş ada: ikinci iş sağda baloncukta */}
        <AnimatePresence>{cap?.second && <SplitBubble key={`b-${cap.second}`} kind={cap.second} height={cap.height} islandWidth={width} detached={detached} />}</AnimatePresence>
        {/* Ekrana yapışık çentik: saf siyah, üst köşeler düz, yalnızca alt köşeler yuvarlak (taşınınca hepsi) */}
        <motion.div
          ref={ref}
          data-island
          className="relative overflow-hidden bg-black"
          initial={false}
          animate={{
            width,
            height,
            borderTopLeftRadius: detached ? radius : 0,
            borderTopRightRadius: detached ? radius : 0,
            borderBottomLeftRadius: radius,
            borderBottomRightRadius: radius,
            boxShadow: SHADOW,
          }}
          transition={transition}
          onPointerEnter={() => {
            // Bölünmüş adada ana kapsülün üstüne gelince ada onun bölümüyle açılsın (baloncuğunkiyle değil)
            const tab = cap?.second ? TAB_OF[cap.kind] : undefined;
            if (tab) useNook.getState().setPendingTab(tab);
          }}
        >
          {/* Canlı hava durumu & gece atmosferi */}
          <IslandAtmosphere width={width} height={height} />

          <AnimatePresence>
            {mode === "expanded" && <Panels key="panels" />}
            {mode === "search" && (
              <Suspense key="search" fallback={null}>
                <SnippetPicker fallback={<SearchPanel />} />
              </Suspense>
            )}
            {mode === "tour" && (
              <Suspense key="tour" fallback={null}>
                <Tour onCentered={setTourCentered} />
              </Suspense>
            )}
            {mode === "brief" && (
              <Suspense key="brief" fallback={null}>
                <Brief />
              </Suspense>
            )}
          </AnimatePresence>

          {/* Nook'un arkasındaki parıltı: yalnızca durum varken, durumun renginde */}
          <Halo pose={pose} color={status ? STATUS_COLOR[status] : null} transition={transition} />

          {/* z-10: panellerin katmanı yüzün tıklamalarını yutmasın */}
          <motion.div className="absolute z-10" initial={false} animate={pose} transition={transition}>
            <motion.div {...nookBirth()}>
              <motion.div animate={nudge}>
              <motion.div initial={false} animate={awayPose(outing)}>
              <Nook
                expression={expression}
                status={status}
                grooving={playing && !(mode === "expanded" && lookTab)}
                color={nookColor}
                look={nookLook}
                bounds={ref}
              />
              </motion.div>
              </motion.div>
            </motion.div>
          </motion.div>

          <AnimatePresence>{intro && <Intro key="intro" />}</AnimatePresence>
          <AnimatePresence>
            {cap?.kind === "update" && <UpdateCapsule key="update" />}
            {cap?.kind === "music" && media && <MusicCapsule key="music" media={media} />}
            {cap?.kind === "download" && <DownloadMini key="dl" />}
            {cap?.kind === "focus" && <FocusCapsule key="focus" />}
            {cap?.kind === "claude" && <ClaudeCapsule key="claude" />}
            {cap?.kind === "event" && <EventMini key="event" />}
            {cap?.kind === "watch" && <StopwatchMini key="watch" />}
            {cap?.kind === "listen" && <ListenMini key="listen" />}
            {cap?.kind === "offline" && <OfflineCapsule key="offline" />}
            {cap?.kind === "sleep" && <SleepCapsule key="sleep" />}
            {cap?.kind === "info" && <InfoCapsule key="info" />}
            {cap?.kind === "camp" && <Campfire key="camp" width={width} height={height} />}
            {cap?.kind === "fish" && <FishCapsule key="fishcap" />}
          </AnimatePresence>
          <PrivacyDots mode={mode} />
          <UndoBar show={mode === "expanded"} />
          <ContextMenu bounds={ref} refreshOnly={mode === "gate"} />
          {/* Yuvarlak sağ/sol alt köşelerde iç katmanların (kart, kenarlık, parıltı) dışarı sızmasını önleyen saf siyah iç çerçeve */}
          <div className="pointer-events-none absolute inset-0 z-30 rounded-[inherit]" style={{ boxShadow: "inset 0 0 0 1.5px #000000" }} />

          <AnimatePresence>
            {mode === "osd" && <OsdView key="osd" />}
            {mode === "toast" && <ToastView key="toast" />}
            {mode === "alarm" && <AlarmView key="alarm" />}
            {mode === "reminder" && <ReminderView key="reminder" />}
            {mode === "dayclose" && <DayClose key="dayclose" />}
            {mode === "claude" && <ClaudeView key="claude" />}
            {mode === "hum" && <HumView key="hum" />}
            {mode === "guard" && <GuardView key="guard" />}
            {mode === "gate" && <GateView key="gate" />}
          </AnimatePresence>
        </motion.div>
        </div>
        {/* Adanın dışında: iple sarkan ya da kenarda balık tutan Nook */}
        <AnimatePresence>
          {outing === "hang" && <Dangle key="hang" />}
          {outing === "fish" && <Fishing key="fish" width={width} height={height} />}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}

/**
 * Açılır listenin (select) seçenekleri adanın dışına taşar; imleç oraya gidince ada kapanıp
 * listeyi de götürüyordu. Liste açıkken ada açık kalır; seçince, Esc'te ya da odak gidince bırakır.
 */
function useSelectHold() {
  useEffect(() => {
    const isSelect = (t: EventTarget | null) => t instanceof HTMLSelectElement;
    const hold = (on: boolean) => useNook.getState().setHold("select", on);
    const down = (e: PointerEvent) => isSelect(e.target) && hold(true);
    const release = (e: Event) => isSelect(e.target) && hold(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && hold(false);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("change", release, true);
    window.addEventListener("focusout", release, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("change", release, true);
      window.removeEventListener("focusout", release, true);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
}

function Halo({
  pose,
  color,
  transition,
}: {
  pose: { left: number; top: number; scale: number };
  color: string | null;
  transition: object;
}) {
  // Yalnızca bir durum varken (renkli). Varsayılan beyaz parıltı ve CSS blur katmanı kaldırıldı:
  // şeffaf pencerede GPU blur katmanı adanın yuvarlak sağ/sol alt köşelerinden dışarı renk/beyaz çizgi sızdırıyordu.
  const size = FACE * pose.scale * 2.6;
  const visible = color ? 1 : 0;
  const lastColor = useRef(color);
  if (color) lastColor.current = color;
  const activeColor = color ?? lastColor.current;
  return (
    <motion.div
      className="pointer-events-none absolute z-[5] rounded-full"
      initial={false}
      animate={{
        left: pose.left + FACE / 2 - size / 2,
        top: pose.top + FACE / 2 - size / 2,
        width: size,
        height: size,
        opacity: visible,
        background: activeColor ? `radial-gradient(circle, ${activeColor} 0%, transparent 58%)` : "none",
      }}
      transition={{ ...transition, opacity: { duration: 0.35 }, background: { duration: 0.35 } }}
    />
  );
}

/** Dil değiştirilip sayfa yeniden yüklendiyse açılış animasyonu bir kez atlanır */
function skipIntro() {
  try {
    if (!sessionStorage.getItem("nook-skip-intro")) return false;
    sessionStorage.removeItem("nook-skip-intro");
    return true;
  } catch {
    return false;
  }
}

/** Taşınmış adanın tam ekran hâlini Nook'un yerine kaydırma (sayfa = ekran; kenarlarda pay kalır) */
function shiftToward(pos: { fx: number; fy: number }, w: number, h: number) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const PAD = 24;
  const left = Math.min(Math.max(PAD, pos.fx * W - w / 2), Math.max(PAD, W - w - PAD));
  const top = Math.min(Math.max(ISLAND_TOP, pos.fy * H), Math.max(ISLAND_TOP, H - h - PAD));
  return { x: Math.round(left + w / 2 - W / 2), y: Math.round(top - ISLAND_TOP) };
}
