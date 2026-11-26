import { useEffect } from "react";
import { pauseFrames, setFrameRate } from "../lib/frameCap";
import {
  applySettings, remoteProfile, wakeConfig,
  clipboardClear,
  clipboardClearIf,
  clipboardPrune,
  consumeSelfWrite,
  EVENTS,
  inspectPaths,
  isPrimary,
  mediaResync,
  releaseFocus,
  setInteractive,
  subscribe,
  syncAutostart,
  type DevicesPayload,
  type DownloadItem,
  type IslandPos,
  type PrivacyPayload,
  type MediaPayload,
  type StatsPayload,
  type SysEvent,
  type VolumePayload,
  type ClipPayload,
  type ClipImagePayload,
  type ClipFilesPayload,
} from "../lib/bridge";
import { looksForeign, translateMode, translateToUser } from "../lib/assist";
import { localizeEvent } from "../lib/sysText";
import { note } from "../lib/log";
import { detectSensitive, SENSITIVE_CLEAR_MS, SENSITIVE_LABEL } from "../lib/sensitive";
import { fetchWeather } from "../lib/weather";
import { MOVE_ANTIC, pickMove } from "../lib/moveFx";
import { chatSavePending, isLive, isSleeping, SULK_BELOW, useNook, type Antic, type Settings } from "../store/nook";
import { islandModeOf } from "./useIslandMode";
import { playAntic } from "./useAntics";
import { dec, locale, tt } from "../lib/i18n";
import type { DeckKey } from "../lib/deck";

/** "12 dakikadır", "1 saat 20 dakikadır", "3 saattir" — ve ek almadan: "12 dakika", "3 saat" */
function awayText(mins: number) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const since = !h ? tt("{0} dakikadır", m) : !m ? tt("{0} saattir", h) : tt("{0} saat {1} dakikadır", h, m);
  const plain = !h ? tt("{0} dakika", m) : !m ? tt("{0} saat", h) : tt("{0} saat {1} dakika", h, m);
  return { since, plain };
}

type Line = (t: string, d: string) => string;
/** Dönüş karşılamaları: ne kadar uzun kalındıysa o kadar meraklı/özlemiş */
const WELCOME: { upTo: number; antic: Antic; titles: Line[]; details: string[] }[] = [
  {
    upTo: 20,
    antic: "surprised",
    titles: [
      (t) => tt("{0} yoktun, sıkılmaya başlamıştım", t),
      (t) => tt("Hop, geldin! {0} bekliyordum", t),
      (t) => tt("{0} neredeydin? Ben burada saydım", t),
      (t) => tt("Çay mı demledin? {0} yoktun", t),
      (t) => tt("Geldin mi? {0} tavana bakıyordum", t),
      (t) => tt("{0} ortalıkta yoktun, ne yaptın?", t),
    ],
    details: [tt("Neyse ki döndün"), tt("Bana da getirseydin bari"), tt("Kaldığın yerden devam"), tt("Ben hiç kıpırdamadım, söz")],
  },
  {
    upTo: 60,
    antic: "shy",
    titles: [
      (t) => tt("{0} neredeydin sen? Korktum!", t),
      (t) => tt("Beni unuttun sandım, {0} yoktun", t),
      (t) => tt("Oh be, geldin! {0} merak ettim", t),
      (t) => tt("{0} kayıptın, haber verseydin ya", t),
      (_, d) => tt("Sensiz {0} geçti, çok sessizdi", d),
      (t) => tt("{0} ekrana tek başıma baktım", t),
    ],
    details: [tt("Bir dahakine söyle, meraktan öldüm"), tt("Neyse, döndün ya, gerisi önemsiz"), tt("Seni görünce içim rahatladı"), tt("Gel bakalım, neler kaçırdın")],
  },
  {
    upTo: 180,
    antic: "love",
    titles: [
      (t) => tt("{0} yoktun, seni çok özledim!", t),
      (_, d) => tt("Neredeydin {0} boyunca? Arıyordum seni", d),
      (t) => tt("Sonunda! {0} bekliyorum, korkmuştum", t),
      (_, d) => tt("{0} sonra geri dönüş, hoş geldin!", d),
      (t) => tt("Az daha kayıp ilanı veriyordum, {0} yoktun", t),
      (t) => tt("{0} pencereden bakıp durdum", t),
    ],
    details: [tt("Bir daha bu kadar uzun gitme, tamam mı?"), tt("Sarılmak serbest"), tt("Su içmeyi unutma, uzun ara verdin"), tt("Geldin ya, günüm şenlendi")],
  },
  {
    upTo: Infinity,
    antic: "love",
    titles: [
      (t) => tt("{0} neredeydin sen?! Çok korktum", t),
      (_, d) => tt("Bütün gün seni bekledim, tam {0}", d),
      (t) => tt("Hoş geldin! {0} yalnızdım", t),
      (_, d) => tt("{0} oldu ya! Beni bırakıp gittin sandım", d),
      (t) => tt("{0} uyuyamadım bile, nihayet geldin", t),
    ],
    details: [tt("Bir dahakine beni de götür"), tt("Seni görünce kalbim yerine geldi"), tt("Neler yaptın, anlat bakalım"), tt("Hadi, bugün neler var bakalım")],
  },
];

const pick = <T,>(xs: T[], last: number) => {
  let i = Math.floor(Math.random() * xs.length);
  if (xs.length > 1 && i === last) i = (i + 1) % xs.length;
  return i;
};
let lastTitle = -1;

/** Sistem uzun süre boşta → Nook uyur. Uyanınca uzun uyuduysa "özledim", kısaysa şaşırır; çok uzunsa karşılar. */
export function useIdleFeed() {
  useEffect(() => {
    let sleptAt = 0;
    return subscribe<boolean>(EVENTS.idle, (asleep) => {
      const st = useNook.getState();
      const wasSleeping = isSleeping(st);
      st.setAsleep(asleep);
      if (asleep) {
        sleptAt = Date.now();
        return;
      }
      if (!sleptAt || !wasSleeping) return;
      // Uyku, son dokunuştan "uyku süresi" sonra başlar — gerçek uzaklık ondan fazla
      const mins = Math.round((Date.now() - sleptAt + st.settings.sleepAfterSec * 1000) / 60_000);
      sleptAt = 0;
      const every = st.settings.welcomeBack;
      if (!isPrimary || !every || mins < every || st.fullscreen) {
        playAntic(mins > 3 ? "love" : "surprised");
        return;
      }
      const tier = WELCOME.find((w) => mins <= w.upTo)!;
      const { since, plain } = awayText(mins);
      lastTitle = pick(tier.titles, lastTitle);
      const name = st.settings.userName.trim();
      const detail = tier.details[Math.floor(Math.random() * tier.details.length)];
      st.pushToast({ kind: "welcome", title: tier.titles[lastTitle](since, plain), detail: name ? `${name}, ${/^I/.test(detail) ? detail.charAt(0) : detail.charAt(0).toLocaleLowerCase(locale())}${detail.slice(1)}` : detail, ms: 6500 });
      playAntic(tier.antic);
    });
  }, []);
}

let secretTimer = 0;
/** Bu oturumda "çevirebilirim" kartı gösterildi mi (her yabancı kopyada tekrar çıkmasın) */
let askedTranslate = false;
let autoClearTimer = 0;

/** "Kopyaladıktan X dk sonra panoyu boşalt" — her yeni kopyada süre baştan başlar */
function scheduleAutoClear() {
  const mins = useNook.getState().settings.clipAutoClear;
  window.clearTimeout(autoClearTimer);
  if (mins > 0) autoClearTimer = window.setTimeout(() => void clipboardClear(), mins * 60_000);
}

/** Bu uygulamadan kopyalananlar geçmişe girmez (Ayarlar › Pano) */
function ignoredApp(app: string) {
  if (!app) return false;
  return useNook.getState().settings.clipIgnore.some((x) => x.trim().toLowerCase().replace(/\.exe$/, "") === app);
}

/** Geçmişte kalmayan pano görsellerini diskten sil */
function pruneImages() {
  const keep = useNook.getState().clips.flatMap((c) => (c.kind === "image" && c.path ? [c.path] : []));
  void clipboardPrune(keep).catch(() => {});
}

/** Rust pano izleyicisinden gelen metin, görsel ve dosyaları havuza ekler (yalnızca ana ada). */
export function useClipboardFeed() {
  useEffect(() => {
    if (!isPrimary) return;
    const offImage = subscribe<ClipImagePayload>(EVENTS.clipboardImage, (c) => {
      scheduleAutoClear();
      if (ignoredApp(c.app)) return;
      useNook.getState().pushClipImage(c.path, c.width, c.height, c.app);
      pruneImages();
    });
    const offFiles = subscribe<ClipFilesPayload>(EVENTS.clipboardFiles, (c) => {
      scheduleAutoClear();
      if (ignoredApp(c.app) || !c.paths.length) return;
      useNook.getState().pushClipFiles(c.paths, c.app);
    });
    // Ekran kilitlenince pano boşalır (geçmiş kalır)
    const offLock = subscribe<boolean>(EVENTS.locked, (locked) => {
      if (locked && useNook.getState().settings.clipClearOnLock) void clipboardClear();
    });
    const offText = subscribe<ClipPayload>(EVENTS.clipboard, ({ text, app }) => {
      if (consumeSelfWrite(text)) return;
      scheduleAutoClear();
      if (ignoredApp(app)) {
        note(`pano: ${app} yok sayıldı`);
        return;
      }
      const s = useNook.getState();
      // Hassas veri: geçmişe girmez, çevrilmez, uyarılır ve bir dakika sonra panodan silinir
      const secret = s.settings.sensitiveGuard ? detectSensitive(text) : null;
      if (secret) {
        note(`pano: hassas veri (${secret})`);
        s.pushToast({ kind: "sensitive", title: tt("Hassas veri · {0}", SENSITIVE_LABEL[secret]), detail: tt("Pano geçmişine eklenmedi · 60 sn sonra panodan silinecek"), ms: 6500 });
        playAntic("surprised");
        window.clearTimeout(secretTimer);
        secretTimer = window.setTimeout(() => {
          void clipboardClearIf(text).then((cleared) => {
            if (cleared) useNook.getState().pushToast({ kind: "sensitive", title: tt("Panodan silindi"), detail: tt("{0} artık panoda değil", SENSITIVE_LABEL[secret]), ms: 4000 });
          });
        }, SENSITIVE_CLEAR_MS);
        return;
      }
      s.pushClip(text, app);
      pruneImages();
      // Yabancı dilde metin → Türkçesi kartta ve Pano'da
      const foreign = looksForeign(text);
      note(`pano: ${text.length} karakter, yabancı=${foreign}, çeviri ayarı=${s.settings.translate}`);
      if (!s.settings.translate || !foreign) return;
      const mode = translateMode();
      if (mode === "off") return;
      if (mode === "ask") {
        // Gemini anahtarı yok: metni izin almadan dışarı göndermeyiz; Pano'da sorulur
        const clip = useNook.getState().clips.find((c) => c.text === text);
        if (clip) useNook.getState().patchClip(clip.id, { askTranslate: true });
        if (!askedTranslate) {
          askedTranslate = true;
          s.pushToast({ kind: "translate", title: tt("Bunu çevirebilirim"), detail: tt("Pano'da \"Çevir\"e bas"), ms: 5000 });
        }
        return;
      }
      void translateToUser(text)
        .then((out) => {
          note(`çeviri: ${out ? `${out.length} karakter` : "yok"}`);
          if (!out) return;
          const st = useNook.getState();
          const clip = st.clips.find((c) => c.text === text);
          if (clip) st.patchClip(clip.id, { translation: out, askTranslate: false });
          if (!st.hovered) st.pushToast({ kind: "translate", title: tt("Çeviri"), detail: out, ms: Math.min(9000, 3500 + out.length * 40) });
        })
        .catch((e) => {
          // Ağ ya da kota: kartta "Tekrar dene" çıksın, sessizce kaybolmasın
          console.warn("[nook] çeviri", e);
          const st = useNook.getState();
          const clip = st.clips.find((c) => c.text === text);
          if (clip && !clip.translation) st.patchClip(clip.id, { askTranslate: true });
        });
    });
    return () => {
      offImage();
      offFiles();
      offLock();
      offText();
    };
  }, []);
}

/** Sistem medya oturumu (Spotify, YouTube…) → "şu an çalan". */
export function useMediaFeed() {
  useEffect(() => {
    const off = subscribe<MediaPayload | null>(EVENTS.media, (m) => useNook.getState().setMedia(m));
    void mediaResync();
    return off;
  }, []);
}

/** Uzun süre yüksek kalan yük için uyarılar: eşik, ne kadar sürmeli, uyarıdan sonra ne kadar susmalı */
const CPU_HIGH = 90;
const CPU_FOR = 120_000;
const MEM_HIGH = 92;
const MEM_FOR = 60_000;
const ALERT_QUIET = 30 * 60_000;
/** C: diskinde boş yer bunun altına inince günde bir kez */
const DISK_LOW = 0.08;

export function useStatsFeed() {
  useEffect(() => {
    let cpuSince = 0;
    let memSince = 0;
    let cpuWarned = 0;
    let memWarned = 0;
    let diskDay = "";
    return subscribe<StatsPayload>(EVENTS.stats, (s) => {
      const st = useNook.getState();
      st.setStats(s);
      // Pilde / enerji tasarrufunda animasyonlar 30 karede
      setFrameRate((s.saver && st.settings.powerSaver) || st.settings.lightMode ? 30 : 60);
      if (!isPrimary || !st.settings.sysAlerts) return;
      const now = Date.now();
      // Oyundayken yük yüksek olur — o sırada uyarma
      const quiet = st.fullscreen;
      cpuSince = s.cpu >= CPU_HIGH ? cpuSince || now : 0;
      if (cpuSince && now - cpuSince >= CPU_FOR && now - cpuWarned > ALERT_QUIET && !quiet) {
        cpuWarned = now;
        st.pushToast({ kind: "alert", title: tt("İşlemci uzun süredir %{0}", Math.round(s.cpu)), detail: tt("Sistem sekmesinde ne olduğuna bak"), ms: 6000 });
        playAntic("hot");
      }
      const memPct = s.memTotal ? (s.memUsed / s.memTotal) * 100 : 0;
      memSince = memPct >= MEM_HIGH ? memSince || now : 0;
      if (memSince && now - memSince >= MEM_FOR && now - memWarned > ALERT_QUIET && !quiet) {
        memWarned = now;
        st.pushToast({ kind: "alert", title: tt("Bellek dolmak üzere · %{0}", Math.round(memPct)), detail: tt("Kullanmadığın birkaç uygulamayı kapat"), ms: 6000 });
        playAntic("dizzy");
      }
      const today = new Date().toDateString();
      if (s.diskTotal && diskDay !== today && (s.diskTotal - s.diskUsed) / s.diskTotal < DISK_LOW && !quiet) {
        diskDay = today;
        const free = (s.diskTotal - s.diskUsed) / 1024 ** 3;
        st.pushToast({ kind: "alert", title: tt("C: diski doluyor"), detail: tt("{0} GB boş kaldı", dec(free)), ms: 6000 });
        playAntic("surprised");
      }
    });
  }, []);
}

/** Lukonnect: mouse, kulaklık, vantilatör. */
export function useDevicesFeed() {
  useEffect(() => subscribe<DevicesPayload>(EVENTS.devices, (d) => useNook.getState().setDevices(d)), []);
}

/** Olaya göre Nook'un tepkisi. */
const REACTION: Partial<Record<SysEvent["kind"], Antic>> = {
  charging: "love",
  unplugged: "surprised",
  "usb-in": "surprised",
  "usb-out": "wink",
  audio: "hum",
  "device-low": "surprised",
  "headset-charging": "love",
  fan: "wink",
};

/** Şarj, USB, kulaklık… → kısa olay kartı. Kart sırayla gösterilir. */
export function useEventFeed() {
  useEffect(
    () =>
      subscribe<SysEvent>(EVENTS.event, (e) => {
        const { settings, pushToast } = useNook.getState();
        if (!settings.events) return;
        // Yerlerine kendi kartları çıkar: internet gelince kesinti süresi + ping (netDrop), pil alt sınırı (batteryCare)
        if (e.kind === "online" && settings.netCapsule) return;
        if (e.kind === "battery-low" && settings.batteryCare && Number(e.detail.replace(/\D/g, "")) >= settings.batteryLow) return;
        pushToast(localizeEvent(e));
        const reaction = REACTION[e.kind];
        if (reaction) playAntic(reaction);
      }),
    [],
  );

  // Kuyruğun başındaki kartı süre dolunca kaldır. Süre yalnızca kart gerçekten ekrandayken işler:
  // alarm çalarken, oyunda ada gizliyken ya da ada açıkken gelen bildirim beklemede kalır, sonra gösterilir.
  // Fare adanın üzerindeyse (hovered) kullanıcı okuyor veya tıklayacaktır; fare gidene kadar bildirim bekler.
  const head = useNook((s) => s.toasts[0]);
  const showing = useNook((s) => !s.fullscreen && islandModeOf(s) === "toast");
  const holdToast = useNook((s) => s.hovered);
  useEffect(() => {
    if (!head || !showing || holdToast) return;
    const t = window.setTimeout(() => useNook.getState().shiftToast(), head.ms ?? 3400);
    return () => window.clearTimeout(t);
  }, [head?.id, showing, holdToast]);
}

/** Yeni ekran görüntüsü → rafa düşer, Nook sevinir (yalnızca ana ada). */
export function useScreenshotFeed() {
  useEffect(() => {
    if (!isPrimary) return;
    return subscribe<string>(EVENTS.screenshot, async (path) => {
      const files = await inspectPaths([path]).catch(() => []);
      if (!files.length) return;
      const { addFiles, pushToast, setMood, settings } = useNook.getState();
      addFiles(files);
      setMood("happy");
      window.setTimeout(() => useNook.getState().mood === "happy" && setMood("idle"), 900);
      if (settings.events) pushToast({ kind: "screenshot", title: tt("Ekran görüntüsü rafta"), detail: files[0].name });
    });
  }, []);
}

const OSD_MS = 1500;

/** Ses/parlaklık değişince ada kısa süre gösterge olur. */
export function useOsdFeed() {
  useEffect(() => {
    let timer = 0;
    const show = (kind: "volume" | "brightness", value: number, muted = false) => {
      const { settings, setOsd } = useNook.getState();
      if (!settings.osd) return;
      const prev = useNook.getState().osd;
      const dir = prev && prev.kind === kind ? Math.sign(value - prev.value) || (muted !== prev.muted ? (muted ? -1 : 1) : 0) : 0;
      setOsd({ kind, value, muted, dir });
      window.clearTimeout(timer);
      timer = window.setTimeout(() => useNook.getState().setOsd(null), OSD_MS);
    };
    const offV = subscribe<VolumePayload>(EVENTS.volume, (v) => show("volume", v.value, v.muted));
    const offB = subscribe<number>(EVENTS.brightness, (b) => show("brightness", b));
    return () => {
      offV();
      offB();
      window.clearTimeout(timer);
    };
  }, []);
}

/** "İmleci takip et": pencere taşınmadan önce ada bir efektle kaybolur, sonra yeni ekranda belirir. */
export function useRelocateFeed() {
  useEffect(() => {
    let done = 0;
    const off = subscribe<string>(EVENTS.relocate, (msg) => {
      const [phase, d] = msg.split(":");
      const dir = d === "-1" ? -1 : 1;
      const st = useNook.getState();
      window.clearTimeout(done);
      if (phase === "out") {
        st.setRelocating(true);
        st.setMove({ kind: pickMove(st.settings.moveStyle), dir, phase: "out" });
        return;
      }
      st.setRelocating(false);
      const kind = st.move?.kind ?? pickMove(st.settings.moveStyle);
      st.setMove({ kind, dir, phase: "in" });
      // Belirme bitince olağan hâline döner
      done = window.setTimeout(() => {
        useNook.getState().setMove(null);
        playAntic(MOVE_ANTIC[kind]);
      }, 850);
    });
    return () => {
      off();
      window.clearTimeout(done);
    };
  }, []);
}

/** Ada sürüklenip bırakıldı: yeni yer ayar olarak saklanır (Rust pencereleri buna göre yerleştirir) */
export function useIslandPosFeed() {
  useEffect(() => {
    if (!isPrimary) return;
    return subscribe<IslandPos | null>(EVENTS.islandPos, (pos) => useNook.getState().updateSettings({ islandPos: pos ?? null }));
  }, []);
}

let shelfHold = 0;

/** Raf kısa süre açık kalsın (bırakılacak yer); imleç gelince üzerine gelme açık tutar */
function openShelf(ms: number) {
  const st = useNook.getState();
  st.setTab("shelf");
  st.setHold("shelf-drop", true);
  window.clearTimeout(shelfHold);
  shelfHold = window.setTimeout(() => useNook.getState().setHold("shelf-drop", false), ms);
}

/**
 * Raf: dosya sürüklerken fare sallanınca açılır; Ctrl+Alt+S Gezgin'de seçili dosyaları ekler.
 * Yalnızca imlecin olduğu ekrandaki adaya gelir.
 */
export function useShelfFeed() {
  useEffect(() => {
    const offShake = subscribe(EVENTS.shelfShake, () => {
      openShelf(6000);
      playAntic("surprised");
    });
    const offAdd = subscribe<string[]>(EVENTS.shelfAdd, async (paths) => {
      const files = paths.length ? await inspectPaths(paths).catch(() => []) : [];
      const st = useNook.getState();
      if (!files.length) {
        openShelf(2500);
        st.pushToast({ kind: "shelf", title: tt("Gezgin'de seçili dosya yok"), detail: tt("Dosyaları seç, sonra kısayola bas"), ms: 3500, force: true });
        return;
      }
      st.addFiles(files);
      st.setMood("happy");
      window.setTimeout(() => useNook.getState().mood === "happy" && useNook.getState().setMood("idle"), 900);
      st.pushToast({ kind: "shelf", title: tt("{0} öğe rafta", files.length), detail: files.map((f) => f.name).join(", "), ms: 3500 });
    });
    // Telefondan Paylaş › Nook: dosya İndirilenler › Nook Mobil'e kaydedildi, rafa da düşer
    const offPhone = subscribe<string[]>(EVENTS.shelfPhone, async (paths) => {
      const files = await inspectPaths(paths).catch(() => []);
      if (!files.length) return;
      const st = useNook.getState();
      st.addFiles(files);
      st.setMood("happy");
      window.setTimeout(() => useNook.getState().mood === "happy" && useNook.getState().setMood("idle"), 900);
      st.pushToast({ kind: "shelf", title: tt("Telefondan rafa geldi"), detail: files.map((f) => f.name).join(", "), ms: 3500 });
    });
    return () => {
      offShake();
      offAdd();
      offPhone();
      window.clearTimeout(shelfHold);
    };
  }, []);
}

/** Ekrandan yazı kopyala: Rust seçilen alandaki yazıyı okuyup panoya yazdı; adada kısa önizleme */
export function useOcrFeed() {
  useEffect(
    () =>
      subscribe<string>(EVENTS.ocr, (text) => {
        const one = text.replace(/\s+/g, " ").trim();
        useNook.getState().pushToast(
          one
            ? { kind: "clip", title: tt("Yazı kopyalandı"), detail: one.length > 90 ? `${one.slice(0, 90)}…` : one, ms: 3500, force: true }
            : { kind: "clip", title: tt("Yazı bulunamadı"), detail: tt("Yazının tamamını içine alan bir alan seç"), ms: 3000, force: true },
        );
      }),
    [],
  );
}

/**
 * Yayın maskesi: Rust ekran paylaşımı / OBS algılar; kısayol (Ctrl+Alt+L) elle açıp kapatır.
 * Algılama değişince elle verilen karar sıfırlanır (bir sonraki yayında yine kendiliğinden açılır).
 */
export function useLiveFeed() {
  useEffect(() => {
    const offAuto = subscribe<{ on: boolean; source: string }>(EVENTS.share, (a) => {
      const st = useNook.getState();
      const was = isLive(st);
      st.setLive(a, null);
      const now = isLive(useNook.getState());
      if (!isPrimary || now === was) return;
      st.pushToast(
        now
          ? { kind: "live", title: tt("Canlı yayındayız"), detail: tt("{0} · Not, Pano, Bildirimler gizlendi", a.source || tt("Ekran paylaşımı")), ms: 4500 }
          : { kind: "live", title: tt("Yayın bitti"), detail: tt("Gizlenen bölümler yeniden açık"), ms: 3000 },
      );
    });
    const offToggle = subscribe(EVENTS.shareToggle, () => {
      const st = useNook.getState();
      const next = !isLive(st);
      st.setLive(null, next);
      if (isPrimary) st.pushToast({ kind: "live", title: next ? tt("Yayın maskesi açık") : tt("Yayın maskesi kapalı"), detail: next ? tt("Not, Pano, Bildirimler gizlendi") : tt("Her şey yeniden görünür"), ms: 3000 });
    });
    return () => {
      offAuto();
      offToggle();
    };
  }, []);
}

/** Genel kısayol → hızlı arama. */
export function useSearchFeed() {
  useEffect(() => subscribe(EVENTS.search, () => useNook.getState().setSearching(true)), []);
}

/**
 * Ada kapanınca klavye odağı Nook'ta kalmasın (not yazdıktan sonra vb.):
 * odağı önceki uygulamaya geri ver.
 */
export function useFocusRelease() {
  const hovered = useNook((s) => s.hovered);
  const searching = useNook((s) => s.searching);
  const pinned = useNook((s) => s.pinned);
  useEffect(() => {
    if (hovered || searching || pinned) return;
    const el = document.activeElement;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.blur();
    // Aramadan sohbete geçince kalan "zorla tıklanabilir" durumu da temizle
    void setInteractive(false);
    void releaseFocus();
  }, [hovered, searching, pinned]);
}

/** "Tüm ekranlar" modunda diğer adalardaki raf/pano/ayar değişikliklerini al. */
export function useStorageSync() {
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      // Alışkanlıklar, Claude ve haberler ayrı kayıtta: öbür ada eski hâlini geri yazmasın
      if (e.key === "nook-habits") return void import("../lib/habits").then((m) => m.useHabits.persist.rehydrate());
      if (e.key === "nook-claude") return void import("../lib/claude").then((m) => m.useClaude.persist.rehydrate());
      if (e.key === "nook-news") return void import("../lib/news").then((m) => m.useNews.persist.rehydrate());
      if (e.key !== "nook") return;
      // Cevap yalnızca ana adada akar: orada öbür pencerenin kaydı sohbeti eski hâline döndürmesin
      const busy = isPrimary && (useNook.getState().chatBusy || chatSavePending());
      const chat = useNook.getState().chat;
      void Promise.resolve(useNook.persist.rehydrate()).then(() => busy && useNook.setState({ chat }));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
}

const native = (s: Settings, deck: DeckKey[] | null) => ({
  monitorMode: s.monitorMode,
  monitorName: s.monitorName,
  sleepAfterSec: s.sleepAfterSec,
  shortcut: s.shortcut,
  askShortcut: s.askShortcut,
  voiceShortcut: s.voiceShortcut,
  shieldShortcut: s.shieldShortcut,
  shieldLock: s.lockEnabled && !!s.lockHash,
  shieldMuteMic: s.shieldMuteMic ?? true,
  shieldMuteCalls: s.shieldMuteCalls ?? true,
  autoScreenshots: s.autoScreenshots,
  hideInFullscreen: s.hideInFullscreen,
  gameSecondScreen: s.gameSecondScreen ?? true,
  gameIntro: s.gameIntro,
  breakReminderMin: s.breakReminderMin,
  islandPos: s.islandPos ?? null,
  uiScale: s.uiScale ?? 1,
  trayLabels: {
    open: tt("Adayı aç"),
    studio: "Nook Studio",
    center: tt("Adayı ortala"),
    tour: tt("Nook nedir?"),
    quiet: (s.quietUntil ?? 0) > Date.now() ? tt("Sessizliği bitir ({0})", new Date(s.quietUntil).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })) : tt("1 saat sessiz"),
    update: tt("Güncellemeleri denetle"),
    quit: tt("Nook'tan çık"),
  },
  shelfShake: s.shelfShake ?? true,
  shelfShortcut: s.shelfShortcut ?? "",
  plainPasteShortcut: s.plainPasteShortcut ?? "",
  outputShortcut: s.outputShortcut ?? "",
  outputCycle: s.outputCycle ?? [],
  headphoneDrop: s.headphoneDrop ?? 0,
  liveShortcut: s.liveShortcut ?? "",
  humShortcut: s.humShortcut ?? "",
  snippetShortcut: s.snippetShortcut ?? "",
  // Ayar kapalıysa kısayol hiç kaydedilmez
  ocrShortcut: s.ocr === false ? "" : s.ocrShortcut ?? "",
  humAuto: s.humAuto ?? false,
  logDays: s.logDays ?? 14,
  wallpaperCycle: s.wallpaperCycle ?? null,
  tailscaleKeep: s.tailscaleKeep ?? false,
  shortcutsOffInGame: s.shortcutsOffInGame ?? true,
  // Klavye kısayolu atanmış kısayol tuşları
  deckHotkeys: (deck ?? []).filter((k) => k.hotkey).map((k) => ({ id: k.id, accel: k.hotkey! })),
});

/** Tam ekran oyun/video → ada kaçar (Rust ardından pencereyi gizler). Gizliyken kare çizilmez. */
export function useFullscreenFeed() {
  useEffect(() => {
    let hide = 0;
    const off = subscribe<boolean>(EVENTS.fullscreen, (on) => {
      useNook.getState().setFullscreen(on);
      window.clearTimeout(hide);
      // Kaçış animasyonu bitsin, pencere gizlensin (Rust: 260 ms), sonra durdur
      if (on) hide = window.setTimeout(() => pauseFrames(true), 400);
      else pauseFrames(false);
    });
    // Ekran kilitliyken de kimse bakmıyor: çizim dursun, açılınca kaldığı yerden sürsün
    const offLock = subscribe<boolean>(EVENTS.locked, (locked) => {
      if (locked) pauseFrames(true);
      else if (!useNook.getState().fullscreen) pauseFrames(false);
    });
    return () => {
      off();
      offLock();
      window.clearTimeout(hide);
      pauseFrames(false);
    };
  }, []);
}

/** Mikrofon / kamera kullanımı — yeni başlayan uygulama için kısa bir kart. */
export function usePrivacyFeed() {
  useEffect(() => {
    let first = true;
    return subscribe<PrivacyPayload>(EVENTS.privacy, (p) => {
      const { privacy: prev, setPrivacy, pushToast, settings } = useNook.getState();
      setPrivacy(p);
      if (first) {
        first = false;
        return;
      }
      if (!settings.events) return;
      const newMic = p.mic.filter((a) => !prev.mic.includes(a));
      const newCam = p.camera.filter((a) => !prev.camera.includes(a));
      if (newCam.length) pushToast({ kind: "camera", title: tt("Kamera kullanılıyor"), detail: newCam.join(", ") });
      else if (newMic.length) pushToast({ kind: "mic", title: tt("Mikrofon açık"), detail: newMic.join(", ") });
    });
  }, []);
}

/** Tarayıcı indirmeleri: süren indirmeler adada, biten dosya rafa. */
export function useDownloadsFeed() {
  useEffect(() => {
    const offActive = subscribe<DownloadItem[]>(EVENTS.downloads, (d) => useNook.getState().setDownloads(d));
    const offDone = isPrimary
      ? subscribe<string>(EVENTS.downloadDone, async (path) => {
          const files = await inspectPaths([path]).catch(() => []);
          if (!files.length) return;
          const { addFiles, pushToast, setMood, settings, care } = useNook.getState();
          addFiles(files);
          care(1);
          setMood("happy");
          window.setTimeout(() => useNook.getState().mood === "happy" && setMood("idle"), 900);
          if (settings.events) pushToast({ kind: "download", title: tt("İndirme tamamlandı"), detail: tt("{0} rafta", files[0].name) });
        })
      : () => {};
    return () => {
      offActive();
      offDone();
    };
  }, []);
}

const WEATHER_EVERY = 30 * 60_000;
/** Başarısız olunca daha sık dene (sabah internet geç bağlanıyor) */
const WEATHER_RETRY = 2 * 60_000;

/** Hava durumu: açılışta ve 30 dakikada bir (ya da şehir değişince). Başarısızsa 2 dakikada bir ve
 *  bağlantı gelir gelmez yeniden dener; nedeni (bağlantı yok, şehir bulunamadı) ekranda yazar. */
export function useWeatherFeed() {
  const enabled = useNook((s) => s.settings.weather);
  const city = useNook((s) => s.settings.weatherCity);
  useEffect(() => {
    if (!enabled) {
      useNook.getState().setWeather(null);
      return;
    }
    let alive = true;
    let next = 0;
    const plan = (ms: number) => {
      window.clearTimeout(next);
      next = window.setTimeout(load, ms);
    };
    const load = () =>
      fetchWeather(city)
        .then((w) => {
          if (!alive) return;
          useNook.getState().setWeather(w);
          plan(WEATHER_EVERY);
        })
        .catch((e) => {
          if (!alive) return;
          console.warn("[nook] hava durumu", e);
          const notFound = e instanceof Error && e.message === tt("şehir bulunamadı");
          useNook.getState().setWeatherError(notFound ? tt("Şehir bulunamadı, adını kontrol et") : !navigator.onLine ? tt("İnternet bağlantısı yok") : tt("Hava durumu alınamadı"));
          plan(WEATHER_RETRY);
        });
    const online = () => plan(1500);
    window.addEventListener("online", online);
    // Şehir yazılırken her tuşta istek atma
    plan(800);
    return () => {
      alive = false;
      window.clearTimeout(next);
      window.removeEventListener("online", online);
    };
  }, [enabled, city]);
}

/**
 * Nook'un sevgisi zamanla azalır: 1 saat ilgilenilmezse saatte ~6 puan.
 * Kapalıyken geçen süre de sayılır (en fazla 40 puan). Küsken ilgilenince barışır.
 */
export function useAffection() {
  useEffect(() => {
    if (!isPrimary) return;
    const { lastCare, care } = useNook.getState();
    const idleHours = (Date.now() - lastCare) / 3600_000 - 1;
    if (idleHours > 0) care(-Math.min(40, Math.round(idleHours * 3)));

    const t = window.setInterval(() => {
      const s = useNook.getState();
      if (Date.now() - s.lastCare > 3600_000 && !isSleeping(s)) s.care(-1);
    }, 10 * 60_000);

    // Küslükten çıkınca sevin
    let prev = useNook.getState().affection;
    const unsub = useNook.subscribe((s) => {
      if (prev < SULK_BELOW && s.affection >= SULK_BELOW) playAntic("love");
      prev = s.affection;
    });
    return () => {
      window.clearInterval(t);
      unsub();
    };
  }, []);
}

/** Ayarları Rust'a ve Windows başlangıcına uygula (yalnızca ana ada; açılışta ve her değişimde). */
export function useSettingsSync() {
  const settings = useNook((s) => s.settings);
  const deck = useNook((s) => s.deck);
  const key = JSON.stringify(native(settings, deck));
  useEffect(() => {
    if (!isPrimary) return;
    void applySettings(native(useNook.getState().settings, useNook.getState().deck)).catch((e) => {
      console.warn("[nook] ayarlar", e);
      // Kısayolu başka bir program tutuyorsa sessizce çalışmamak yerine söyle
      const m = /Kısayol kaydedilemedi \(([^:]+):\s*([^)]*)/.exec(String(e));
      if (m) {
        // Aynı kısayol Nook'ta iki işe verildiyse "başka program" demesin
        const dup = m[2].includes("başka bir işte");
        useNook.getState().pushToast({
          kind: "chat",
          title: tt("{0} kullanılamıyor", m[1]),
          detail: dup ? tt("Nook'ta başka bir işe de verilmiş — Studio › Ayarlar › Klavye kısayolları'ndan değiştir") : tt("Başka bir program tutuyor — Studio › Ayarlar › Klavye kısayolları'ndan değiştir"),
          ms: 9000,
        });
      }
    });
  }, [key]);
  useEffect(() => {
    if (!isPrimary) return;
    void syncAutostart(settings.autostart).catch((e) => console.warn("[nook] autostart", e));
  }, [settings.autostart]);
  // "Hey Nook" dinleyicisi
  useEffect(() => {
    if (!isPrimary) return;
    void wakeConfig(settings.wakeWord, settings.wakeSensitivity).catch(() => {});
  }, [settings.wakeWord, settings.wakeSensitivity]);
  // Telefondaki Nook aynı renkte/adla görünsün, Argus'ta aynı profili kullansın
  const profileKey = JSON.stringify([settings.faceColor, settings.nookName, settings.look, settings.argusProfile]);
  useEffect(() => {
    if (!isPrimary) return;
    const { faceColor, nookName, look, argusProfile } = useNook.getState().settings;
    void remoteProfile({ color: faceColor, name: nookName, look, argusProfile }).catch(() => {});
  }, [profileKey]);
}

/**
 * Açılışta kalıcı raftaki yolları yeniden doğrular: silinmiş dosyaları atar,
 * görselleri asset protokolü kapsamına yeniden ekler (kapsam oturumluktur).
 */
export function useShelfRevalidation() {
  useEffect(() => {
    if (!isPrimary) return;
    const { shelf, revalidateShelf, clips } = useNook.getState();
    if (shelf.length)
      inspectPaths(shelf.map((i) => i.path))
        .then(revalidateShelf)
        .catch(() => {});
    // Pano görselleri de: silinmişler geçmişten çıkar, kalanlar önizlenebilsin
    const images = clips.filter((c) => c.kind === "image" && c.path);
    if (images.length)
      inspectPaths(images.map((c) => c.path!))
        .then((alive) => {
          const ok = new Set(alive.map((m) => m.path));
          for (const c of images) if (!ok.has(c.path!)) useNook.getState().removeClip(c.id);
        })
        .catch(() => {});
  }, []);
}
