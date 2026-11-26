/**
 * Nook Mobil: pano geçmişi ve not sekmeleri köprüye aynalanır (telefon oradan okur); telefondan gelen
 * not ve görünüm değişiklikleri, kısayol basışları ("nook://remote") buradaki depoya uygulanır. Yalnızca ana adada çalışır.
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { EVENTS, fileIcon, inTauri, isPrimary, remoteEnabled, subscribe } from "../lib/bridge";
import { useNook, type Pad } from "../store/nook";
import { normalizeColor, normalizeLook, type Look } from "../lib/look";
import { useClaude } from "../lib/claude";
import { snoozeWater, waterInfo } from "./useFeatures";
import { getTodayWater, useHabits } from "../lib/habits";
import { appPathOf, getDeck, getQuickState, isDangerous, keyVisual, refreshQuickState, runKey } from "../lib/deck";
import { getAutomations, runAutomationNow, saveAutomations, triggerLabel, triggerMeta } from "../lib/automations";
import { NOTES } from "../lib/notes";
import { tt } from "../lib/i18n";

/** Telefona gönderilen geçmiş en fazla bu kadar */
const MAX_CLIPS = 80;
const MAX_HUMS = 40;

/** Uygulama tuşlarının simgeleri (telefonda da kendi simgeleriyle görünsün); bir kez okunur */
const appIcons = new Map<string, string | null>();

interface NoteCmd {
  op: "set" | "add" | "remove" | "rename";
  id: string;
  text?: string;
  title?: string;
}

/**
 * Telefondan basılan tuşlar sırayla çalışır: art arda iki "mikrofon aç/kapa" aynı anki hâli okuyup ikisi de
 * aynı yöne çevirmesin. Bitince güncel hâl okunup telefona gider (simge hemen değişsin); Windows yeni hâli
 * biraz geç bildirebildiği için bir kez daha tazelenir.
 */
let phoneQueue: Promise<unknown> = Promise.resolve();
function phoneRun(run: () => Promise<unknown>) {
  phoneQueue = phoneQueue
    .then(run)
    .catch(() => {})
    .then(() => refreshQuickState(false))
    .then(() => {
      mirror();
      window.setTimeout(() => void refreshQuickState(false).then(mirror), 800);
    });
}

/** Köprüye en son gönderilen aynanın imzası */
let sentSig = "";
/** Telefon köprüsü açık mı (Ayarlar › Telefon); kapalıyken ayna hiç hazırlanmaz */
let bridgeOn = false;

function mirror() {
  if (!bridgeOn) return;
  const { clips, pads, padId, hums, shelf, diary } = useNook.getState();
  const deck = getDeck();
  const quick = getQuickState();
  // Simgesi henüz okunmamış uygulama tuşları: okununca ayna yeniden gider
  const missing = deck.map(appPathOf).filter((p): p is string => !!p && !appIcons.has(p));
  if (missing.length) {
    missing.forEach((p) => appIcons.set(p, null));
    void Promise.all(missing.map((p) => fileIcon(p, 48).then((i) => appIcons.set(p, i)))).then(mirror);
  }
  const data = {
      clips: clips.slice(0, MAX_CLIPS).map((c) => ({
        id: c.id,
        kind: c.kind ?? "text",
        text: c.text,
        color: c.color,
        at: c.at,
        app: c.app ?? null,
        pinned: !!c.pinned,
        // Görselin önbellekteki dosyası: telefon yalnızca bu kimlikle isteyebilir
        path: c.kind === "image" ? c.path ?? null : null,
        files: c.kind === "files" ? (c.paths ?? []).length : 0,
      })),
      pads: pads.map((p) => ({ id: p.id, title: p.title, text: p.text, at: p.at })),
      padId,
      claude: claudeMirror(),
      // PC'den telefona haberler: Claude onayları telefona da bildirim olarak gitsin mi (köprü yeni istekleri buna bakarak iletir)
      push: { claude: useNook.getState().settings.phoneClaudeAsks !== false },
      // quiet: PC'nin sessiz saatleri; telefon kendi sayacıyla hatırlatırken bu aralıkta susar
      water: { ...waterInfo(), count: getTodayWater(), goal: useHabits.getState().waterGoal, quiet: useNook.getState().settings.quietHours ?? null },
      habits: useHabits.getState().habits,
      shelf: shelf.map((i) => ({ id: i.id, name: i.name, ext: i.ext, size: i.size, isDir: i.isDir, isImage: i.isImage, pinned: !!i.pinned, addedAt: i.addedAt, path: i.path })),
      // Nook'un günlüğü: son iki hafta, en yeni önce
      diary: Object.keys(diary)
        .sort()
        .reverse()
        .map((day) => ({ day, text: diary[day].text, at: diary[day].at })),
      deck: deck.map((k) => {
        const vis = keyVisual(k, quick);
        return {
          id: k.id,
          label: vis.muted ? tt("{0} kapalı", k.label) : k.label,
          icon: vis.iconName,
          color: vis.color,
          steps: k.steps.length,
          home: !!k.home,
          danger: isDangerous(k),
          appIcon: appIcons.get(appPathOf(k) ?? "") ?? null,
        };
      }),
      autos: getAutomations().map((a) => ({
        id: a.id,
        label: a.label,
        on: a.on,
        when: triggerLabel(a.when),
        icon: triggerMeta(a.when).icon,
        color: triggerMeta(a.when).color,
        steps: a.steps.length,
      })),
      hums: hums.slice(0, MAX_HUMS).map((h) => ({ id: h.id, title: h.title, artist: h.artist, cover: h.cover ?? null, url: h.url ?? null, at: h.at, phone: !!h.phone })),
  };
  // Yalnızca bir şey değiştiyse gönder (15 saniyelik tazeleme çoğu zaman aynı aynayı üretir).
  // Suyun `nextAt`i her çağrıda birkaç ms kayar: karşılaştırırken dakikaya yuvarlanır.
  const sig = JSON.stringify({ ...data, water: { ...data.water, nextAt: data.water.nextAt && Math.round(data.water.nextAt / 60_000) } });
  if (sig === sentSig) return;
  sentSig = sig;
  void invoke("remote_mirror", { data }).catch(() => {
    sentSig = "";
  });
}

/** Telefondaki Claude ekranı: oturumlar (en yeni önce), bekleyen onaylar, plan kullanımı */
function claudeMirror() {
  const { setup, sessions, asks, plan } = useClaude.getState();
  return {
    present: !!setup?.present,
    hooked: !!setup?.hooked,
    sessions: Object.values(sessions)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12)
      .map(({ id, project, state, action, prompt, reply, updatedAt, turnAt, edits, commands, files }) => ({ id, project, state, action, prompt, reply, updatedAt, turnAt, edits, commands, files })),
    asks: asks.map(({ askId, session, project, tool, title, detail, questions, canAlways, rule, code, at }) => ({ askId, session, project, tool, title, detail, questions, canAlways, rule, code, at })),
    plan,
  };
}

function applyNote(cmd: NoteCmd) {
  const s = useNook.getState();
  switch (cmd.op) {
    case "set":
      // Açık sekme düzenleniyorsa ekrandaki metin de değişsin; değilse yalnızca o sekme
      if (cmd.id === s.padId) s.setNote(cmd.text ?? "");
      else useNook.setState({ pads: s.pads.map((p) => (p.id === cmd.id ? { ...p, text: cmd.text ?? "", at: Date.now() } : p)) });
      break;
    case "add": {
      if (s.pads.some((p) => p.id === cmd.id)) break;
      let n = s.pads.length + 1;
      while (s.pads.some((p) => p.title === `Not ${n}`)) n++;
      const pad: Pad = { id: cmd.id, title: cmd.title?.trim() || `Not ${n}`, text: cmd.text ?? "", at: Date.now() };
      // PC'de açık sekme değişmez
      useNook.setState({ pads: [...s.pads, pad] });
      break;
    }
    case "remove":
      s.removePad(cmd.id);
      break;
    case "rename":
      if (cmd.title) s.renamePad(cmd.id, cmd.title);
      break;
  }
}

export function usePhoneSync() {
  useEffect(() => {
    if (!inTauri || !isPrimary) return;
    let timer = 0;
    const schedule = () => {
      if (!bridgeOn) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(mirror, 600);
    };
    // Köprü açılınca (ve açılışta açıksa) her şey bir kez gönderilir; kapalıyken hiçbir şey hazırlanmaz
    const setBridge = (on: boolean) => {
      if (on === bridgeOn) return;
      bridgeOn = on;
      if (!on) return window.clearTimeout(timer);
      sentSig = "";
      void refreshQuickState(false).then(mirror);
      // Yama notları değişmez: bir kez, yalnızca metinleri
      void invoke("remote_notes", {
        notes: NOTES.map((n) => ({ version: n.version, date: n.date, headline: n.headline, major: !!n.major, items: n.items.map((i) => ({ title: i.title, text: i.text })) })),
      }).catch(() => {});
    };
    void remoteEnabled().then(setBridge);
    const offBridge = subscribe<boolean>(EVENTS.remoteEnabled, setBridge);
    const unsub = useNook.subscribe((st, prev) => {
      if (st.clips !== prev.clips || st.pads !== prev.pads || st.padId !== prev.padId || st.hums !== prev.hums || st.shelf !== prev.shelf || st.diary !== prev.diary || st.deck !== prev.deck || st.automations !== prev.automations || st.reminder !== prev.reminder || st.settings.waterEvery !== prev.settings.waterEvery || st.settings.quietHours !== prev.settings.quietHours || st.settings.phoneClaudeAsks !== prev.settings.phoneClaudeAsks) schedule();
    });
    // Su sayacı ve mikrofon/ses durumu düzenli olarak telefon aynasında tazelenir
    const tick = window.setInterval(() => {
      if (bridgeOn) void refreshQuickState(false).then(mirror);
    }, 15_000);
    // Claude'da onay isteği hemen telefona yansısın
    const unsubClaude = useClaude.subscribe((st, prev) => {
      if (!bridgeOn) return;
      if (st.asks !== prev.asks) {
        window.clearTimeout(timer);
        mirror();
      } else if (st.sessions !== prev.sessions || st.plan !== prev.plan || st.setup !== prev.setup) schedule();
    });
    const unsubHabits = useHabits.subscribe(schedule);
    const off = subscribe<{ kind: string; cmd: NoteCmd; op?: string; own?: boolean; on?: boolean; id?: string; look?: Partial<Look>; color?: string | null }>("nook://remote", (e) => {
      if (e.kind === "note") applyNote(e.cmd);
      if (e.kind === "shelf" && e.op === "remove" && e.id) useNook.getState().removeShelf(e.id);
      // Telefondaki su hatırlatmasına cevap: yalnızca PC'de de hatırlatma bekliyorsa (iki kez sayılmasın)
      if (e.kind === "water") {
        const due = waterInfo().due;
        // PC'de hatırlatma bekliyorsa ya da telefon kendi sayacıyla / ana ekrandan saydıysa (own) sayılır;
        // PC'de zaten "İçtim" denmiş bir hatırlatmaya telefondan gelen ikinci cevap sayılmaz
        if ((e.op === "drank" || e.op === "drink") && (due || e.own)) {
          useHabits.getState().drinkGlass();
        } else if (e.op === "snooze" && due) {
          snoozeWater();
        }
      }
      if (e.kind === "habit" && e.id) {
        useHabits.getState().completeHabit(e.id);
      }
      // Telefondan kısayol tuşuna basıldı, otomasyon şimdi çalıştırıldı ya da açılıp kapandı
      if (e.kind === "deck" && e.op === "run") {
        const k = getDeck().find((x) => x.id === e.id);
        if (k) phoneRun(() => runKey(k));
        else if (e.id) void runAutomationNow(e.id).then(() => mirror());
      }
      if (e.kind === "deck" && e.op === "run-auto" && e.id) {
        void runAutomationNow(e.id).then(() => mirror());
      }
      if (e.kind === "deck" && e.op === "auto") saveAutomations(getAutomations().map((a) => (a.id === e.id ? { ...a, on: !!e.on } : a)));
      // Telefondan görünüm değişti
      if (e.kind === "look") {
        const s = useNook.getState();
        s.updateSettings({ look: normalizeLook(e.look), faceColor: e.color ? normalizeColor(e.color) : s.settings.faceColor });
      }
    });
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(tick);
      unsub();
      unsubClaude();
      unsubHabits();
      off();
      offBridge();
      bridgeOn = false;
    };
  }, []);
}
