/**
 * Yeni özelliklerin beslemeleri: odak sayacı, göz/su molası, Windows bildirimleri, sesli komut,
 * ekrana sor, internet durumu, oyun özeti, günlük istatistik ve Nook'un oyun teklifi.
 * Kalıcı durumu değiştirenler yalnızca ana adada çalışır.
 */
import { useEffect } from "react";
import {
  EVENTS,
  isPrimary,
  onlineState,
  sttPreload,
  subscribe,
  voiceStart,
  voiceStop,
  type GamePayload,
  type GamePeekPayload,
  type NotificationPayload,
  type VoicePayload,
} from "../lib/bridge";
import { transcribe } from "../lib/assist";
import { aiErrorText } from "../lib/ai";
import { note } from "../lib/log";
import { sendChat } from "../lib/chat";
import { runLocalCommand } from "../lib/voiceCommands";
import { warmGemini } from "../lib/ai";
import { modelsFor } from "./useGemini";
import { appsCached } from "../lib/bridge";
import { playSfx } from "../lib/sfx";
import { dayCloseDue, openBrief, openDayClose } from "../lib/brief";
import { notesDue, openNotes } from "../lib/notes";
import { nextPhase, remaining, stopFocus } from "../lib/focus";
import { dayKey, isQuiet, isSleeping, useNook } from "../store/nook";
import { islandModeOf } from "./useIslandMode";
import { playAntic } from "./useAntics";
import { tt } from "../lib/i18n";
import { logDiaryMinute } from "../lib/diary";
import { isWhatsAppNotif, useWhatsApp } from "../lib/whatsapp";
import { habitOn, useHabits } from "../lib/habits";
import { noteOnline } from "../lib/netDrop";

/** Odak sayacı: faz bitince sıradakine geçer. */
export function useFocusTimer() {
  useEffect(() => {
    if (!isPrimary) return;
    const t = window.setInterval(() => {
      const f = useNook.getState().focus;
      if (!f || f.endsAt === null) return;
      const left = remaining(f);
      // Faz Nook kapalıyken ya da bilgisayar uykudayken çoktan bitti: tur sayılmasın, kendi kendine dönüp durmasın
      if (left < -120_000) stopFocus();
      else if (left <= 0) nextPhase();
    }, 500);
    return () => window.clearInterval(t);
  }, []);
}

/** Son su içiminden bu yana geçen aktif dakika — "Sonra" bunu geri sarar */
let waterMinutes = 0;
const SNOOZE_MIN = 15;
/** Son içilen an (telefon, PC kapalıyken ya da başında değilken kendi sayacını buradan sürdürür) */
let waterLast = Date.now();

/**
 * Nook Mobil için su durumu: hatırlatma telefonda da çıkar, hangi taraftan cevaplanırsa iki tarafta da
 * kapanır. `nextAt` tahmin (sayaç yalnızca bilgisayar başındayken ilerler); `away`: kullanıcı başında değil
 */
export function waterInfo() {
  const s = useNook.getState();
  const every = s.settings.waterEvery;
  return {
    every,
    due: s.reminder?.kind === "water" && s.reminder.phase === "due",
    nextAt: every > 0 ? Date.now() + Math.max(1, every - waterMinutes) * 60_000 : null,
    last: waterLast,
    away: isSleeping(s),
  };
}

let stretchMinutes = 0;
let eyeMinutes = 0;

/** "İçtim": Nook da bardağıyla içer, sonra hatırlatma kapanır. Hatırlatma yokken de (Bugün'den) kaydedilebilir. */
export function drankWater() {
  const s = useNook.getState();
  waterMinutes = 0;
  waterLast = Date.now();
  s.track({ water: 1 });
  s.care(2);
  // İçme animasyonu sürerken ya da başka bir mola kartı beklerken yalnızca sayılır
  if (s.reminder && !(s.reminder.kind === "water" && s.reminder.phase !== "drinking")) return;
  s.setReminder({ kind: "water", phase: "drinking" });
  playAntic("drink");
  window.setTimeout(() => {
    if (useNook.getState().reminder?.kind === "water") useNook.getState().setReminder(null);
    playAntic("love");
  }, 2400);
}

/** "Sonra": Hatırlatmayı ertele (Su: 15 dk, Göz: 10 dk, Esneme: 45 dk). */
export function snoozeReminder(kind?: "water" | "eye" | "stretch" | "habit") {
  const s = useNook.getState();
  const k = kind ?? s.reminder?.kind ?? "water";
  if (k === "water") {
    waterMinutes = Math.max(0, s.settings.waterEvery - SNOOZE_MIN);
  } else if (k === "eye") {
    eyeMinutes = 10;
  } else if (k === "stretch") {
    stretchMinutes = 45;
  }
  s.setReminder(null);
  playAntic("nod");
}

/** "Sonra": 15 dakika sonra yeniden hatırlat. */
export function snoozeWater() {
  snoozeReminder("water");
}

/** Alışkanlıklar'dan "Yaptım": sıradaki hatırlatma baştan sayılsın */
export function resetBreak(id: string) {
  if (id === "eyes") eyeMinutes = 0;
  else if (id === "stretch") stretchMinutes = 0;
}

/** Göz Dinlendirme tamamlandı (20-20-20 kuralı) */
export function doneEye(autoFinished?: boolean) {
  const s = useNook.getState();
  eyeMinutes = 0;
  useHabits.getState().completeHabit("eyes");
  s.care(4);
  playAntic("wink");
  if (!autoFinished) {
    s.setReminder(null);
    playAntic("love");
  } else {
    window.setTimeout(() => {
      useNook.getState().setReminder(null);
      playAntic("love");
    }, 1800);
  }
}

/** Duruş & Esneme tamamlandı */
export function doneStretch() {
  const s = useNook.getState();
  stretchMinutes = 0;
  s.setReminder({ kind: "stretch", phase: "stretching" });
  useHabits.getState().completeHabit("stretch");
  s.care(4);
  playAntic("stretch");
  window.setTimeout(() => {
    useNook.getState().setReminder(null);
    playAntic("love");
  }, 2400);
}

/** Doğrudan adada hatırlatıcı kartını tetikler (deneme / başlat için) */
export function triggerReminder(kind: "water" | "eye" | "stretch") {
  const s = useNook.getState();
  s.setReminder({ kind, phase: "due" });
  if (kind === "eye") playAntic("wink");
  else if (kind === "stretch") playAntic("stretch");
  else playAntic("surprised");
}

/**
 * Dakikada bir: bugünün istatistiği (Karne) ve mola hatırlatıcıları.
 *  - 20-20-20: 20 dk kesintisiz kullanımda "20 sn uzağa bak"
 *  - Su: ayardaki aralıkla; cevaplanana kadar adada durur
 *  - Duruş & Esneme: 90 dakikada bir adada sevimli esneme kartı
 * Bilgisayar boştaysa (uyku) sayaçlar sıfırlanır; oyunda/tam ekranda hatırlatma yapılmaz.
 */
export function useDayTracker() {
  useEffect(() => {
    if (!isPrimary) return;
    const t = window.setInterval(() => {
      const s = useNook.getState();
      const away = isSleeping(s);
      const working = !!s.focus && s.focus.phase === "work" && s.focus.endsAt !== null;
      s.track({
        active: away ? 0 : 1,
        music: s.media?.playing ? 1 : 0,
        focus: working ? 1 : 0,
        moodSum: s.affection,
        moodN: 1,
      });
      void logDiaryMinute(away);

      if (away) {
        eyeMinutes = 0;
        return;
      }
      eyeMinutes += 1;
      // Akşam "Günü kapat" kartı: günde bir kez, ada boşta ve kapalıyken
      if (dayCloseDue() && islandModeOf(s) === "collapsed" && !s.fullscreen && !isQuiet(s)) openDayClose();
      // Hatırlatma ekranda beklerken sayaç ilerlemez
      if (!s.reminder) {
        waterMinutes += 1;
        stretchMinutes += 1;
      }
      // Aynı dakikada iki mola denk gelirse ilki kalır; ikincisi üstüne yazıp onu yutmasın
      let shown = !!s.reminder;
      const resting = !!s.focus && s.focus.phase !== "work";
      const quiet = s.fullscreen || !!s.ringing || resting || isQuiet(s);

      // Su, göz ve esneme molalarının tek kaynağı ayarlar (waterEvery, eyeBreak, stretchBreak);
      // Alışkanlıklar modülü, Ayarlar, Odak ve tanıtım hep aynı ayarları değiştirir.
      // Göz Dinlendirme Hatırlatması (20-20-20 Kuralı)
      if (s.settings.eyeBreak) {
        // Sessizken (oyun, sessiz saatler, mola) atılmaz: sessizlik bitince bir kez gelir
        if (eyeMinutes >= 20) {
          if (!quiet && !shown) {
            eyeMinutes = 0;
            shown = true;
            s.setReminder({ kind: "eye", phase: "due" });
            playAntic("wink");
          }
        }
      } else {
        eyeMinutes = 0;
      }

      // Duruş & Esneme Hatırlatması (90 dakikada bir)
      if (s.settings.stretchBreak !== false) {
        if (stretchMinutes >= 90 && !shown) {
          if (!quiet) {
            stretchMinutes = 0;
            shown = true;
            s.setReminder({ kind: "stretch", phase: "due" });
            playAntic("stretch");
          }
        }
      } else {
        stretchMinutes = 0;
      }

      // Su Hatırlatması (telefona waterInfo() ile gider; Nook Mobil kendi bildirimini çıkarır)
      if (s.settings.waterEvery > 0) {
        if (waterMinutes >= s.settings.waterEvery && !shown && !s.fullscreen && !s.ringing && !isQuiet(s)) {
          waterMinutes = 0;
          shown = true;
          s.setReminder({ kind: "water", phase: "due" });
          playAntic("surprised");
        }
      } else {
        waterMinutes = 0;
      }

      // Kullanıcının kendi alışkanlıkları: aralığı 0 ise kapalı
      const habits = useHabits.getState().habits;
      const nowTs = Date.now();
      for (const h of habits) {
        if (!habitOn(h)) continue;
        const elapsedMin = h.lastDoneAt ? (nowTs - h.lastDoneAt) / 60_000 : 999;
        if (elapsedMin >= h.intervalMin && !shown && !quiet) {
          useHabits.getState().updateHabit(h.id, { lastDoneAt: nowTs });
          s.setReminder({ kind: "habit", phase: "due", habitId: h.id, title: h.title, icon: h.icon });
          playAntic("nod");
          break;
        }
      }
    }, 60_000);
    // Bir mola kapatılınca (nereden olursa olsun) adada bekleyen kartı da kalksın
    const off = useNook.subscribe((st, prev) => {
      const r = st.reminder;
      if (!r || r.phase !== "due") return;
      if (st.settings === prev.settings && st.reminder === prev.reminder) return;
      if ((r.kind === "water" && st.settings.waterEvery === 0) || (r.kind === "eye" && !st.settings.eyeBreak) || (r.kind === "stretch" && st.settings.stretchBreak === false)) {
        st.setReminder(null);
      }
    });
    const offHabits = useHabits.subscribe((h) => {
      const r = useNook.getState().reminder;
      if (r?.kind !== "habit" || r.phase !== "due") return;
      const item = h.habits.find((x) => x.id === r.habitId);
      if (!item || !habitOn(item)) useNook.getState().setReminder(null);
    });
    return () => {
      window.clearInterval(t);
      off();
      offHabits();
    };
  }, []);
}

/** Windows bildirimleri → listeye; ayar açıksa ve odak/oyun yoksa adada kart. */
export function useNotificationFeed() {
  useEffect(() => {
    if (!isPrimary) return;
    return subscribe<NotificationPayload>(EVENTS.notification, (n) => {
      const s = useNook.getState();
      useWhatsApp.getState().ingestNotification(n);
      if (!s.settings.notifications) return;
      // Uygulama kuralı (Bildirimler › grup başlığı): "mute" hiç alınmaz, "collect" listeye girer ama kart açmaz
      const rule = s.settings.notifyRules?.[n.app];
      if (rule === "mute") return;
      s.pushNotification(n);
      s.track({ notifs: 1 });
      const focusing = s.settings.focusMute && s.focus?.phase === "work" && s.focus.endsAt !== null;
      if (n.call) note(`arama kartı: ${s.fullscreen ? "tam ekran yüzünden gösterilmedi" : focusing ? "odak yüzünden gösterilmedi" : n.quiet ? "eski, gösterilmedi" : "gösterildi"}`);
      // Kart görünmedi şikâyetinde sebebi günlükten okuyabilmek için: kartın akıbeti ve o anki ada durumu
      else
        note(
          `bildirim kartı (${n.app}): ${s.fullscreen ? "tam ekran, gösterilmedi" : focusing ? "odak, gösterilmedi" : n.quiet ? "eski, gösterilmedi" : isQuiet(s) ? "sessiz kip, gösterilmedi" : "kuyruğa girdi"} · ada=${islandModeOf(s)} · sırada=${s.toasts.length}`,
        );
      if (s.fullscreen || focusing || n.quiet || rule === "collect") return;

      // Kullanıcının kendi gönderdiği mesajlar ("Sen: ...") bildirim kartı oluşturmasın
      const rawBody = (n.body ?? "").trim();
      const rawTitle = (n.title ?? "").trim();
      // Kullanıcının kendi gönderdiği mesajları (Sen: / Siz: / You:) bildirim kartı olarak fırlatma
      if (/^(sen|siz|you)\s*:/i.test(rawBody) || /^(sen|siz|you)\s*:/i.test(rawTitle)) return;

      const wa = isWhatsAppNotif(n);
      // WhatsApp bildirim kartları kapatıldıysa / sessize alındıysa adada kart çıkarma
      if (wa && s.settings.whatsappNotify === false) return;

      if (n.call) {
        // Arama beklemez: sıradaki kartların önüne geçer, arama açılınca ya da bitince kalkar
        s.pushToast({ kind: "notify", title: n.title, detail: tt("Arıyor…"), icon: n.icon, phoneKey: n.phoneKey ?? null, call: n.call, ms: 60_000 });
        playAntic("surprised");
        return;
      }
      const replyKey = n.replyKey ?? null;
      s.pushToast({
        kind: "notify",
        title: n.title,
        detail: n.body || n.app,
        icon: n.icon,
        replyKey,
        whatsappChat: wa ? n.title : null,
        phoneKey: n.phoneKey ?? null,
        ms: s.settings.notifySecs ? s.settings.notifySecs * 1000 : replyKey || wa ? 6500 : 4500,
      });
      playAntic("surprised");
    });
  }, []);

  // Telefonda görülen (kapatılan, açılan, okunan) bildirim: listeden ve adadaki karttan kalksın
  useEffect(() => {
    if (!isPrimary) return;
    return subscribe<{ phoneKey: string }>(EVENTS.notificationRemoved, ({ phoneKey }) => {
      if (useNook.getState().toasts.some((t) => t.phoneKey === phoneKey && t.call)) note("arama kartı: telefon bildirimi kaldırdı (açıldı, reddedildi ya da bitti)");
      useNook.setState((s) => ({
        notifications: s.notifications.filter((n) => n.phoneKey !== phoneKey),
        toasts: s.toasts.filter((t) => t.phoneKey !== phoneKey),
      }));
    });
  }, []);
}

/** Baştaki "Hey Nook" (ve yanlış duyulmuş hâlleri: "hey nuk", "hey look"…) */
const WAKE_PREFIX = /^\s*(hey|hay|hei|he|hi|ey)[\s,]*(nook|nuk|nuh|nok|nouk|nook'?a|look|book|nu)\b[\s,.!:;-]*/i;
const stripWake = (t: string) => t.replace(WAKE_PREFIX, "").replace(/^[\s,.!-]+/, "").trim();

/** Sesli komut kaydını yazıya döküp sohbete gönderir. */
export async function handleVoiceAudio(audio: string | null) {
  const s = useNook.getState();
  s.setListening(false);
  if (!audio) return;
  s.setBusy("voice", true);
  try {
    const t0 = performance.now();
    const text = stripWake(await transcribe(audio));
    note(`sesli komut: yazıya dökme ${Math.round(performance.now() - t0)} ms → "${text}"`);
    if (!text) {
      s.pushToast({ kind: "chat", title: tt("Anlayamadım"), detail: tt("Bir daha söyler misin?"), force: true });
      playAntic("suspicious");
      return;
    }
    // Duyduğu cümle hemen görünsün
    // Sesli komut kullanıcının isteği: sessiz saatlerde de görünür
    const heardId = s.pushToast({ kind: "chat", title: tt("Duydum"), detail: `“${text}”`, ms: 4000, force: true });
    // Sık komutlar (aç, çal, ses, durdur…) Gemini'ye sorulmadan hemen yapılır
    const t1 = performance.now();
    const local = await runLocalCommand(text).catch(() => null);
    if (local) note(`sesli komut: yerelde yapıldı ${Math.round(performance.now() - t1)} ms`);
    if (local) {
      s.pushChat({ id: crypto.randomUUID(), role: "user", text, voice: true });
      s.pushChat({ id: crypto.randomUUID(), role: "nook", text: local.note.text });
      useNook.setState((st) => ({ toasts: st.toasts.filter((x) => x.id !== heardId) }));
      s.pushToast({ kind: "chat", title: `“${text}”`, detail: local.note.text, ms: 5000, force: true });
      return;
    }
    // Gerisi Gemini'de, hızlı modelle (seçili model Pro olsa da sesli komut beklemesin)
    void sendChat(text, { voice: true, quick: true });
  } catch (e) {
    s.pushToast({ kind: "chat", title: tt("Sesli komut"), detail: aiErrorText(e), ms: 5000, force: true });
  } finally {
    useNook.getState().setBusy("voice", false);
  }
}

/** Sohbetteki mikrofon düğmesi: bas → dinle, tekrar bas → gönder. */
export async function toggleVoice() {
  const s = useNook.getState();
  if (s.listening) {
    const audio = await voiceStop().catch(() => null);
    await handleVoiceAudio(audio);
  } else if (await voiceStart()) {
    s.setListening(true);
  }
}

/** Kısayolla (basılı tut) sesli komut. */
export function useVoiceFeed() {
  useEffect(() => {
    const off = subscribe<VoicePayload>(EVENTS.voice, (v) => {
      const s = useNook.getState();
      if (v.phase === "start") {
        // Başka bir şeyle uğraşıyorsa (gezinti, açık panel) bırakıp adaya dönsün ve dinlesin
        if (s.outing) s.setOuting(null);
        s.setAntic(null);
        s.setSearching(false);
        s.setPinned(false);
        s.setListening(true);
        playSfx("attention");
        // Konuşma tanıma modeli açılışta değil, ilk dinlemede belleğe alınır (bir saniyeden kısa sürer;
        // açılışta yüklenince hiç konuşulmasa da yüzlerce MB tutuyordu)
        if (s.settings.localStt) void sttPreload().catch(() => {});
        // Kullanıcı konuşurken bağlantı ve model listesi hazırlansın
        const key = s.settings.geminiKey.trim();
        if (key) {
          warmGemini(key);
          void modelsFor(key).catch(() => {});
          void appsCached();
        }
        playAntic("surprised");
      } else if (v.phase === "done") {
        void handleVoiceAudio(v.audio);
      } else {
        s.setListening(false);
        s.pushToast({ kind: "chat", title: tt("Mikrofon"), detail: v.message, ms: 5000 });
      }
    });
    return off;
  }, []);
}

/** Ekrana sor: görüntü sohbete eklenir, ada açık kalır. */
export function useAskScreenFeed() {
  useEffect(
    () =>
      subscribe<string | null>(EVENTS.askScreen, (image) => {
        note(`ekrana sor olayı: ${image ? image.length : tt("görüntü yok")}`);
        const s = useNook.getState();
        if (!image) {
          s.pushToast({ kind: "chat", title: tt("Ekrana sor"), detail: tt("Ekran görüntüsü alınamadı") });
          return;
        }
        s.setAttachment(image);
        s.setSearching(false);
        s.setTab("chat");
        s.setPinned(true);
        playAntic("suspicious");
      }),
    [],
  );
}

/** İnternet bağlantısı */
export function useOnlineFeed() {
  useEffect(() => {
    void onlineState().then((o) => (useNook.getState().setOnline(o), noteOnline(o, true)));
    return subscribe<boolean>(EVENTS.online, (o) => {
      useNook.getState().setOnline(o);
      noteOnline(o);
      playAntic(o ? "love" : "surprised");
    });
  }, []);
}

const duration = (secs: number) => {
  const h = Math.floor(secs / 3600);
  const m = Math.round((secs % 3600) / 60);
  return h ? tt("{0} sa {1} dk", h, m) : tt("{0} dk", m);
};

/** 120 → "2 saattir", 150 → "2 saat 30 dakikadır" */
const since = (mins: number) => {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return !h ? tt("{0} dakikadır", m) : !m ? tt("{0} saattir", h) : tt("{0} saat {1} dakikadır", h, m);
};

/** Oyundan çıkınca: süre ve en yüksek yük. */
export function useGameFeed() {
  useEffect(() => {
    if (!isPrimary) return;
    return subscribe<GamePayload>(EVENTS.game, (g) => {
      if (g.secs < 120) return;
      const s = useNook.getState();
      s.track({ game: Math.round(g.secs / 60) });
      s.logGame(g.app, g.secs);
      if (!s.settings.gameSummary) return;
      s.pushToast({
        kind: "game",
        title: `${g.app} · ${duration(g.secs)}`,
        detail: tt("En yüksek işlemci %{0} · bellek %{1}", Math.round(g.peakCpu), g.peakMem),
        ms: 7000,
      });
      playAntic("hop");
    });
  }, []);

  // Oyun açılınca, ada gizlenmeden önce: makinenin ve cihazların durumu
  useEffect(() => {
    if (!isPrimary) return;
    return subscribe<GamePeekPayload>(EVENTS.gameStart, (g) => {
      const { settings, stats, devices, pushToast } = useNook.getState();
      if (!settings.gameIntro) return;
      const parts = [
        stats && tt("İşlemci %{0}", Math.round(stats.cpu)),
        stats && stats.memTotal > 0 && tt("Bellek %{0}", Math.round((stats.memUsed / stats.memTotal) * 100)),
        devices?.headset && tt("Kulaklık %{0}", devices.headset.percent),
        devices?.mouse && tt("Fare %{0}", devices.mouse.percent),
      ].filter(Boolean);
      pushToast({ kind: "game", title: tt("{0} başlıyor · iyi oyunlar!", g.app), detail: parts.join(" · ") || tt("Ben burada bekliyorum"), ms: 4800 });
      playAntic("wink");
    });
  }, []);

  // Uzun oyun: ada kısa süre görünür, mola hatırlatır
  useEffect(() => {
    if (!isPrimary) return;
    return subscribe<GamePeekPayload>(EVENTS.gameBreak, (g) => {
      useNook.getState().pushToast({
        kind: "break",
        title: tt("{0} {1} oynuyorsun", since(g.mins), g.app),
        detail: tt("Biraz su iç, gözlerini dinlendir, bir esne"),
        ms: 7500,
      });
      playAntic("yawn");
    });
  }, []);
}

const OFFER_EVERY_MS = 2 * 3600_000;

/** Nook sıkılınca (ve ada kapalıyken) oyun teklif eder; açınca doğrudan oyun gelir. */
export function usePlayOffers() {
  useEffect(() => {
    if (!isPrimary) return;
    return useNook.subscribe((st, prev) => {
      if (st.antic !== "bored" || prev.antic === "bored") return;
      if (!st.settings.playOffers || st.hovered || st.fullscreen || st.focus?.phase === "work") return;
      if (Date.now() - st.lastOffer < OFFER_EVERY_MS) return;
      st.setLastOffer(Date.now());
      st.setPendingTab("play");
      st.pushToast({ kind: "play", title: tt("Sıkıldım…"), detail: tt("Benimle oyun oynar mısın? Üstüme gel"), ms: 6000 });
    });
  }, []);
}

/** Açılış animasyonundan sonra özet bu kadar bekler (hava, Argus yüklensin) */
const SUMMARY_DELAY_MS = 2500;
/** Yeni özet tanıtılırken bir kez, o gün zaten açılmış olsa da göster (güncellemenin ardından) */
const SHOWCASE_KEY = "nook-summary-showcase";
const SHOWCASE = "0.2.12";
const showcaseDue = () => {
  try {
    return localStorage.getItem(SHOWCASE_KEY) !== SHOWCASE;
  } catch {
    return false;
  }
};

/** Günün özeti bugün daha gösterilmedi mi */
export function summaryDue() {
  const s = useNook.getState();
  return s.settings.dailySummary && (s.summaryDay !== dayKey() || showcaseDue()) && new Date().getHours() >= 5;
}

/** Günün ilk açılışında ada büyüyüp günün özetini gösterir (bkz. lib/brief). */
export function useDailySummaryOpen() {
  useEffect(() => {
    if (!isPrimary) return;
    let wait: number | undefined;
    // Özetin bu oturumda açıldığı gün: ertesi gün (bilgisayar yalnızca uyuduysa) yeniden açılabilsin
    let done = "";
    const tryOpen = () => {
      const s = useNook.getState();
      // İlk kurulumda tanıtım var; oyun/alarm sırasında araya girme — ilk üzerine gelişte açılır
      if (done === dayKey() || s.intro || s.gate || s.tour || !s.toured || s.fullscreen || s.ringing || s.notes || s.report) return;
      // Güncellemeden sonra önce yama notları; kapanınca sıra özete gelir
      if (notesDue()) {
        void openNotes();
        return;
      }
      if (!summaryDue()) return;
      done = dayKey();
      try {
        localStorage.setItem(SHOWCASE_KEY, SHOWCASE);
      } catch {
        /* önemsiz */
      }
      void openBrief();
    };
    const unsub = useNook.subscribe((st, prev) => {
      if (prev.intro && !st.intro) {
        window.clearTimeout(wait);
        wait = window.setTimeout(tryOpen, SUMMARY_DELAY_MS);
      }
      // Açılış kilidi açıldı: günün karşılaması şimdi
      if (prev.gate && !st.gate) {
        window.clearTimeout(wait);
        wait = window.setTimeout(tryOpen, 1200);
      }
      if (prev.notes && !st.notes) {
        window.clearTimeout(wait);
        wait = window.setTimeout(tryOpen, 1500);
      }
      // Yeni bir güne uykudan/boştan dönüş: Nook hiç kapanmadıysa da günün özeti açılsın
      if (prev.asleep && !st.asleep && done !== dayKey() && summaryDue()) {
        window.clearTimeout(wait);
        wait = window.setTimeout(tryOpen, SUMMARY_DELAY_MS);
      }
    });
    if (!useNook.getState().intro) wait = window.setTimeout(tryOpen, SUMMARY_DELAY_MS);
    return () => {
      unsub();
      window.clearTimeout(wait);
    };
  }, []);
}
