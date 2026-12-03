/**
 * Argus: kullanıcının dizi/film arşivi. Nook okur (Argus kapalıyken de), "İzledim"i Argus'un
 * kendi sunucusu üzerinden yazar (kapalıysa Rust görünmez açıp kapatır).
 *  - İzliyorum / takvim / ne izlesem
 *  - Bugün çıkan bölüm haberi (günde bir kez)
 *  - Tarayıcıda izlenen dizi/filmi tanıyıp "işaretleyeyim mi?" diye sorma
 * Argus olmayan bilgisayarda `snap` hep null kalır ve her şey gizlenir.
 */
import { setHitExtra } from "../hooks/useHitRect";
import { useEffect } from "react";
import { create } from "zustand";
import { convertFileSrc } from "@tauri-apps/api/core";
import { playAntic } from "../hooks/useAntics";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { emitTo, listen } from "@tauri-apps/api/event";
import { argusCard, argusProgress, argusRate, argusUnmark, argusStingers, songToast, argusCheckDir, argusInstall, argusMark, argusOpen, argusSnapshot, argusTmdbAdd, argusTmdbSearch, inTauri, isPrimary } from "./bridge";
import type { IslandMode } from "./layout";
import { ISLAND_TOP, SIDE_CARD_H, sizeFor } from "./layout";
import { cardHit } from "./soundCard";
import { dayKey, useNook } from "../store/nook";
import { isTurkish, locale } from "./i18n";
import { tt } from "./i18n";

export interface ArgusEp {
  season: number;
  episode: number;
  name: string;
  date: string | null;
}

export interface ArgusItem {
  id: string;
  title: string;
  original: string | null;
  status: string | null;
  kind: string | null;
  genres: string[];
  release: string | null;
  runtime: number | null;
  score: number | null;
  /** Kriter kimliği → puan (kriter yoksa "_genel") */
  scores?: Record<string, number>;
  poster: string | null;
  recent: number | null;
  watchDates: string[];
  /** TMDB kimliği ("movie:123" / "tv:456") */
  tmdb?: string | null;
  /** Yarım kalan film: kaldığı yer ve Argus'a yazılan gün */
  resume?: { atMs: number | null; durationMs: number | null; day: string } | null;
  series: {
    aired: number;
    seen: number;
    /** En son izlenen bölümün sırası */
    position: number;
    next: ArgusEp | null;
    latest: ArgusEp | null;
    upcoming: ArgusEp[];
    lastSeen: string | null;
    /** Bugün izlendi diye işaretlenmiş bölümler ("1-3") */
    seenToday: string[];
  } | null;
}

export interface ArgusSnapshot {
  profiles: string[];
  dir: string;
  profile: string;
  profileId: string;
  boardId: string;
  running: boolean;
  items: ArgusItem[];
  episodeDays: Record<string, number>;
  /** Durum seçenekleri, Argus'taki sırayla */
  statuses: string[];
  /** Puan kriterleri [kimlik, ad]; boşsa tek genel puan; Puan sütunu yoksa null */
  rating?: [string, string][] | null;
}

export interface ArgusSuggestion {
  itemId: string;
  season?: number;
  episode?: number;
  /** Başlıkta bölüm yazmıyor, sıradaki bölüm tahmin edildi (yalnızca bölüm uzunluğundaki videolarda geçerli) */
  guess?: boolean;
}

interface ArgusState {
  snap: ArgusSnapshot | null;
  /** Şu an işaretlenen kaydın kimliği */
  busy: string | null;
  /** "Bitti mi? İşaretleyeyim mi?" teklifi */
  suggestion: ArgusSuggestion | null;
  /** Nook'un 15 dk izlenince kendiliğinden bugüne yazdığı (panelde "Geri al") */
  written: ArgusWritten | null;
  /** Film sonuna kadar izlendi: puan sorulan kayıt */
  rate: string | null;
  /** Aramadan seçilen kayıt — panelde ayrıntısı açılır */
  focusId: string | null;
  /** Şu an çalan ve Argus'la eşleşen şey: bugün ne kadar izlendi */
  live: ArgusLive | null;
  /** "Bu Argus'ta yok, ekleyeyim mi?" teklifi */
  fresh: ArgusFresh | null;
}

/** Çalan ama Argus'ta olmayan içerik (TMDB'de bulundu) */
export interface ArgusFresh {
  key: string;
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  names: string[];
  year: string | null;
  poster: string | null;
  popularity: number;
}

export interface ArgusLive extends ArgusSuggestion {
  playedMs: number;
  needMs: number;
}

/** Kendiliğinden yazılan kayıt: geri almak için önceki durum da tutulur */
export interface ArgusWritten {
  sug: ArgusSuggestion;
  day: string;
  /** Yazılan durum (etiket); bölümde null */
  status: string | null;
  /** Yazmadan önceki durum: geri alınca buna döner */
  prev: string | null;
  /** Yarım kalanın devamı: aralığın önceki bitişi (geri alınca ona döner) */
  replaced: string | null;
}

export const useArgus = create<ArgusState>(() => ({ snap: null, busy: null, suggestion: null, written: null, rate: null, focusId: null, live: null, fresh: null }));

const sameLabel = (a: string | null | undefined, b: string) => !!a && a.toLocaleLowerCase("tr") === b.toLocaleLowerCase("tr");

/**
 * Kullanıcının kuralı: bir içerik bir günde 15 dk izlendiyse o güne izlendi yazılır — sormadan.
 * Film sonuna kadar izlendiyse İzlendi; yarıda kaldıysa İzleniyor (daha önce İzlendi ise tekrar izleme,
 * durum korunur). Bölümde durumu Argus kendisi yönetir. Ertesi gün yine 15 dk izlenirse o güne de yazılır.
 */
async function autoWrite(sug: ArgusSuggestion, ended: boolean) {
  const item = findItem(sug.itemId);
  if (!item) return;
  const ep = sug.season && sug.episode ? { season: sug.season, episode: sug.episode } : null;
  const prev = item.status ?? null;
  const statuses = useArgus.getState().snap?.statuses ?? [];
  const watched = statuses.find((x) => sameLabel(x, "İzlendi")) ?? null;
  const watching = statuses.find((x) => sameLabel(x, "İzleniyor")) ?? null;
  // Yarım kalan film (tekrar izlemede de) İzleniyor olur; sonuna kadar izlenince İzlendi
  const status = ep ? null : ended ? (watched ?? prev) : (watching ?? prev);
  const day = dayKey();
  // Yarım kalan filmin devamı: o izleme bugüne uzatılır (başlangıç–bitiş aralığı), tekrar izleme sayılmaz
  // Kaldığın yer kaydı yoksa (eski Argus) İzleniyor durumundaki filmin son tarihi
  const r = ep ? undefined : (item.resume?.day ?? (watching && sameLabel(prev, watching) ? [...item.watchDates].sort().at(-1) : undefined));
  const start = r && r !== day && item.watchDates.includes(r) ? r : undefined;
  const replaced = start ?? null;
  // Aynı gün ikinci yazma (İzleniyor → İzlendi): geri alınca ilk yazmadan önceki hâline dönsün
  const before = useArgus.getState().written;
  const again = !ep && before?.sug.itemId === sug.itemId && before.day === day;
  const s = useNook.getState();
  try {
    await argusMark(item.id, day, ep?.season, ep?.episode, status ?? undefined, start);
    useArgus.setState({ written: again ? { ...before, sug, status } : { sug, day, status, prev, replaced } });
    s.pushToast({
      kind: "argus",
      title: tt("{0}{1} bugüne yazıldı", item.title, ep ? ` ${epLabel(ep)}` : ""),
      detail: `${status ? `${status} · ` : ""}${tt("Geri almak için üstüme gel")}`,
      ms: 7000,
    });
    s.setPendingTab("argus");
    playAntic("nod");
  } catch (e) {
    s.pushToast({ kind: "argus", title: tt("Argus'a yazılamadı"), detail: String(e), ms: 6000 });
  } finally {
    await refreshArgus();
  }
}

/** Puan kartındaki "Kaydet" */
export async function saveRating(itemId: string, scores: Record<string, number>) {
  useArgus.setState({ rate: null });
  const s = useNook.getState();
  try {
    await argusRate(itemId, scores);
    s.pushToast({ kind: "argus", title: tt("Puan yazıldı"), detail: findItem(itemId)?.title ?? "", ms: 3500 });
    playAntic("love");
  } catch (e) {
    s.pushToast({ kind: "argus", title: tt("Puan yazılamadı"), detail: String(e), ms: 6000 });
  } finally {
    await refreshArgus();
  }
}

/** Kendiliğinden yazılanı geri al */
export async function undoWritten() {
  const w = useArgus.getState().written;
  if (!w) return;
  useArgus.setState({ written: null });
  const s = useNook.getState();
  try {
    await argusUnmark(w.sug.itemId, w.day, w.sug.season ?? undefined, w.sug.episode ?? undefined, w.status !== w.prev ? (w.prev ?? undefined) : undefined, w.replaced ?? undefined);
    s.pushToast({ kind: "argus", title: tt("Geri alındı"), detail: findItem(w.sug.itemId)?.title ?? "", ms: 3500 });
  } catch (e) {
    s.pushToast({ kind: "argus", title: tt("Geri alınamadı"), detail: String(e), ms: 6000 });
  } finally {
    await refreshArgus();
  }
}

const REFRESH_MS = 60_000;
const NEWS_KEY = "nook-argus-news";
const lc = (s: string) => s.toLocaleLowerCase("tr");

// ------------------------------------------------------------------ okuma

export async function refreshArgus() {
  if (!inTauri) return;
  try {
    const st = useNook.getState().settings;
    const snap = await argusSnapshot(st.argusProfile, dayKey(), st.argusDir);
    useArgus.setState({ snap });
  } catch (e) {
    console.warn("[nook] argus", e);
  }
}

export const posterSrc = (it: ArgusItem) => (it.poster && inTauri ? convertFileSrc(it.poster) : null);
export const epLabel = (e: { season: number; episode: number }) => `S${e.season}${isTurkish ? "B" : "E"}${e.episode}`;
export const findItem = (id: string | null | undefined) => useArgus.getState().snap?.items.find((i) => i.id === id) ?? null;

const isStatus = (it: ArgusItem, s: string) => lc(it.status ?? "") === lc(s);

/** İzlemekte olduğun diziler: önce en son dokunulan */
export function watching(snap: ArgusSnapshot | null) {
  if (!snap) return [];
  const last = (i: ArgusItem) => Math.max(i.recent ?? 0, i.series?.lastSeen ? Date.parse(i.series.lastSeen) : 0);
  return snap.items.filter((i) => i.series && isStatus(i, "izleniyor")).sort((a, b) => last(b) - last(a));
}

/** Takip edilen (izlenen/izlenmiş) diziler — yeni bölüm haberleri için */
/** Argus'ta izlenmiş sayılan durumlar: İzlendi, Sezon Finali (çıkmış bölümler bitti, dizi sürüyor), Final (dizi bitti) */
export const isWatchedStatus = (it: ArgusItem) => ["izlendi", "sezon finali", "final", "watched", "season finale", "finished"].some((s) => isStatus(it, s));
const tracked = (snap: ArgusSnapshot) => snap.items.filter((i) => i.series && (isStatus(i, "izleniyor") || isWatchedStatus(i)));

export interface CalendarEntry {
  item: ArgusItem;
  ep: ArgusEp;
  date: string;
}

/** Bugün çıkanlar + önümüzdeki iki hafta, tarihe göre */
export function calendar(snap: ArgusSnapshot | null): CalendarEntry[] {
  if (!snap) return [];
  const today = dayKey();
  const out: CalendarEntry[] = [];
  for (const item of tracked(snap)) {
    const s = item.series!;
    if (s.latest?.date === today) out.push({ item, ep: s.latest, date: today });
    for (const ep of s.upcoming) if (ep.date) out.push({ item, ep, date: ep.date });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.item.title.localeCompare(b.item.title, "tr"));
}

export const todayEpisodes = (snap: ArgusSnapshot | null) => calendar(snap).filter((c) => c.date === dayKey());

export function dayLabel(date: string) {
  const today = dayKey();
  const d = new Date(`${date}T12:00:00`);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (date === today) return tt("Bugün");
  if (date === dayKey(tomorrow)) return tt("Yarın");
  return d.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
}

/** Çıkmış mı — Argus'un "ne izlesem" kuralı: vizyon tarihi gelecekteyse önerme, tarihi boşsa öner */
const released = (it: ArgusItem) => {
  // Bölüm listesi var ama hiçbiri yayınlanmamış
  if (it.series && it.series.aired === 0 && it.series.upcoming.length > 0) return false;
  return !(it.release && /^\d{4}-\d{2}-\d{2}/.test(it.release) && it.release.slice(0, 10) > dayKey());
};
const isSeries = (it: ArgusItem) => !!it.series || /dizi|show|yarışma/i.test(it.kind ?? "");

export interface PickFilter {
  kind?: "film" | "dizi" | "all";
  maxMinutes?: number | null;
  genre?: string | null;
}

/** İzleneceklerden, çıkmış olanlar */
export function pickPool(snap: ArgusSnapshot | null, f: PickFilter = {}) {
  if (!snap) return [];
  return snap.items.filter((it) => {
    if (!isStatus(it, "izlenecek") || !released(it)) return false;
    if (f.kind === "film" && isSeries(it)) return false;
    if (f.kind === "dizi" && !isSeries(it)) return false;
    if (f.maxMinutes && (!it.runtime || it.runtime > f.maxMinutes)) return false;
    if (f.genre && !it.genres.some((g) => lc(g).includes(lc(f.genre!)))) return false;
    return true;
  });
}

/** Son 7 günde izlenen bölüm ve film sayısı */
export function weekStats(snap: ArgusSnapshot | null) {
  if (!snap) return null;
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - i);
    return dayKey(d);
  });
  const episodes = days.reduce((a, d) => a + (snap.episodeDays[d] ?? 0), 0);
  const movies = snap.items.filter((i) => !i.series && i.watchDates.some((d) => days.includes(d))).length;
  return { episodes, movies };
}

// ------------------------------------------------------------------ eşleştirme

const norm = (s: string) =>
  ` ${lc(s)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ı/g, "i")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

const EP_PATTERNS: RegExp[] = [
  /\bs(\d{1,2})\s*[:.\-]?\s*e(\d{1,3})\b/i,
  /\b(\d{1,2})x(\d{1,3})\b/i,
  /\bseason\s*(\d{1,2})\D{1,12}episode\s*(\d{1,3})/i,
  /(\d{1,2})\.?\s*sezon\D{1,10}(\d{1,3})\.?\s*b[öo]l[üu]m/i,
  /\bsezon\s*(\d{1,2})\D{1,10}b[öo]l[üu]m\s*(\d{1,3})/i,
];

// Sezonsuz yazımlar ("Tuzlu Kahve 3. Bölüm", "Bölüm 3", "Episode 3") — Türk dizilerinde en yaygını
const BARE_EP_PATTERNS: RegExp[] = [
  /(\d{1,3})\.?\s*b[öo]l[üu]m/i,
  /\bb[öo]l[üu]m\s*(\d{1,3})\b/i,
  /\b(?:episode|ep\.?)\s*(\d{1,3})\b/i,
];

/** `season`: başlıkta sezon yazmıyorsa varsayılacak sezon */
export function parseEpisode(text: string, season = 1): { season: number; episode: number } | null {
  for (const re of EP_PATTERNS) {
    const m = re.exec(text);
    if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  }
  for (const re of BARE_EP_PATTERNS) {
    const m = re.exec(text);
    if (m) return { season, episode: Number(m[1]) };
  }
  return null;
}

/** Ad (ya da orijinal ad) metnin içinde kelime olarak geçen en uzun kayıt */
export function matchTitle(snap: ArgusSnapshot | null, text: string, pool?: ArgusItem[]) {
  if (!snap || !text.trim()) return null;
  const hay = norm(text);
  let best: { item: ArgusItem; len: number } | null = null;
  for (const item of pool ?? snap.items) {
    for (const name of [item.title, item.original]) {
      if (!name) continue;
      const n = norm(name);
      if (n.trim().length < 3) continue;
      if (hay.includes(n) && (!best || n.length > best.len)) best = { item, len: n.length };
    }
  }
  return best?.item ?? null;
}

/**
 * Bölüm/film olmayan videolar: fragman, inceleme, sahne, kesit, klip, derleme, dizi müzikleri…
 * Adı Argus'taki bir kayıtla eşleşse de izlenen bölüm/film sayılmaz, Hum şarkıları da eklenmez.
 * Film sitelerinin başlıklarında sık geçen genel sözcükler ("bilim kurgu", "en iyi", "editör") burada yok:
 * onlar yüzünden düpedüz film izlerken de tanınmıyordu.
 */
export const EXTRA =
  /(^|[^\p{L}])(trailer|teaser|fragman\p{L}*|tanıtım\p{L}*|tanitim\p{L}*|promo|recap|özet|ozet|review|inceleme\p{L}*|reaction|tepki\p{L}*|explained|analiz\p{L}*|behind the scenes|kamera arkası|featurette|sneak peek|first look|ilk bakış|interview|röportaj\p{L}*|roportaj\p{L}*|soundtrack|ost|playlist|müzikleri|müziği|muzikleri|muzigi|easter eggs?|bloopers?|shorts|sahne\p{L}*|kesit\p{L}*|klip\p{L}*|derleme\p{L}*|scenes?|clips?|compilation|highlights?|edits?|montaj\p{L}*|replik\p{L}*)(?=$|[^\p{L}])/iu;

/**
 * Kayıt + metindeki bölüm → öneri. Dizide başlıkta bölüm yazmıyorsa (Netflix gibi) sıradaki bölüm tahmin
 * edilir ama `guess` işaretlenir: izleme takibi bunu yalnızca bölüm uzunluğundaki videolarda kullanır,
 * YouTube'daki kısa sahneler ilk/sıradaki bölüme yazılmaz.
 */
function suggestFor(item: ArgusItem, text: string, title: string): ArgusSuggestion | null {
  // Kullanıcı "İbrahim Selim ile Bu Gece - İki Aile Arasında | 8. Sezon 7. Bölüm"ü izledi, Aile Arasında
  // filmi tekrar izlendi yazıldı: başlıkta sezon + bölüm yazan şey film değildir
  if (!item.series) return !isSeries(item) && EP_PATTERNS.some((re) => re.test(text)) ? null : { itemId: item.id };
  if (EXTRA.test(text)) return null;
  const ep = parseEpisode(text, item.series.next?.season ?? item.series.latest?.season ?? 1);
  if (ep) return { itemId: item.id, season: ep.season, episode: ep.episode };
  // Tahmin yalnızca başlık dizinin adından ibaretse (Netflix gibi): "Muhteşem Yüzyıl | Hürrem'in intikamı"
  // gibi 40 dk'lık YouTube derlemeleri ilk/sıradaki bölüme yazılmaz
  if (!onlyName(item, title, text)) return null;
  const next = item.series.next;
  return next ? { itemId: item.id, season: next.season, episode: next.episode, guess: true } : null;
}

/** Başlığın her parçası kaydın adı (site adları zaten atılır); fazladan açıklama yok */
function onlyName(item: ArgusItem, title: string, text: string) {
  // Başlık yalnızca site adıysa ("Netflix") dizinin adı sanatçı alanındadır
  let segs = segments(title);
  if (!segs.length) segs = segments(text);
  return segs.length > 0 && segs.every((seg) => strength(item, [seg]) >= FRESH_SAME);
}

/** Çalan medya → Argus kaydı + bölüm (yalnızca Argus'taki adlarla) */
export function matchMedia(snap: ArgusSnapshot | null, title: string, artist: string): ArgusSuggestion | null {
  if (!snap) return null;
  const text = `${title} ${artist}`;
  // Her durumdaki kayıt — İzlendi olanlar da (tekrar izleme)
  const item = matchTitle(snap, text);
  return item ? suggestFor(item, text, title) : null;
}

// Başlıktaki ad dışı kalıntılar: site, kalite, dublaj, bölüm yazıları
const SITES = /^(netflix|youtube|prime video|amazon prime video|disney|disney plus|hbo max|max|blutv|blu tv|exxen|gain|tabii|mubi|apple tv|tod|puhutv|twitch|vlc media player|mpv)$/;
const JUNK =
  / (izle|izleyin|full|hd|fhd|uhd|4k|1080p|720p|480p|turkce|dublaj|dublajli|altyazi|altyazili|tek|parca|online|watch|free|film|filmi|dizi|dizisi|sezon|bolum|season|episode|ep|part|official|resmi)(?= )/g;

/** Başlığı " | ", " - " gibi ayraçlardan böler, her parçayı yalın kelimelere indirir (site adları atılır) */
function segments(text: string) {
  return text
    .split(/\s[|•\-–—]\s|\s*\|\s*|\n/)
    .map((seg) => {
      let t = seg;
      for (const re of [...EP_PATTERNS, ...BARE_EP_PATTERNS]) t = t.replace(new RegExp(re.source, "gi"), " ");
      t = norm(t.replace(/\(\s*(19|20)\d\d\s*\)/g, " ")).replace(JUNK, " ").replace(JUNK, " ");
      const w = t.split(" ").filter(Boolean);
      // Sitelerin "Thor 1" yazdığı ilk film: Argus'ta yalnızca "Thor"
      return w.length > 1 && w[w.length - 1] === "1" ? w.slice(0, -1) : w;
    })
    .filter((w) => w.length && !SITES.test(w.join(" ")));
}

/** İki adın benzerliği: ortak kelime / kelimesi çok olanın kelime sayısı (0–1) */
function similarity(a: string[], b: string[]) {
  if (!a.length || !b.length) return 0;
  // "Son Havabükücü" = "Son Hava Bükücü"
  if (a.join("") === b.join("")) return 1;
  const sa = new Set(a);
  const sb = new Set(b);
  const common = [...sa].filter((w) => sb.has(w)).length;
  return common / Math.max(sa.size, sb.size);
}
const words = (s: string) => norm(s).trim().split(" ").filter(Boolean);

/** Kayıt adı başlığın bir parçasını ne kadar karşılıyor — "Avatar", "Avatar Son Hava Bükücü Aang" için zayıf */
function strength(item: ArgusItem, segs: string[][]) {
  let best = 0;
  for (const name of [item.title, item.original]) {
    if (!name) continue;
    const w = words(name);
    for (const seg of segs) best = Math.max(best, similarity(w, seg));
  }
  return best;
}

/** Adlar bu kadar tutuyorsa aynı içerik sayılır */
const SAME = 0.6;
const FRESH_SAME = 0.75;
/** Müzik uygulamaları TMDB'de aranmaz */
const MUSIC_APPS = /spotify|music|itunes|deezer|tidal|foobar|winamp|aimp|musicbee|soundcloud/i;
/** Sorgu → TMDB sonuçları; null: Argus'ta TMDB anahtarı yok */
const tmdbCache = new Map<string, Promise<ArgusFresh[] | null>>();

/** `nokey`: tanınamadı çünkü Argus'ta TMDB anahtarı yok */
export type MediaMatch = { sug: ArgusSuggestion | null; fresh: ArgusFresh | null; nokey?: boolean };

/** Başlıktaki yıl ("… (2026)", "… 2026") */
const yearOf = (text: string) => /\b(19[3-9]\d|20\d\d)\b/.exec(text)?.[1] ?? null;

/**
 * Çalan şeyi tanır. Argus'taki ad başlıkla iyi tutuyorsa doğrudan o; tutmuyorsa (ya da hiç yoksa)
 * TMDB'ye sorar: bulunan içerik Argus'taysa (TMDB kimliği ya da adıyla) o kayıt, değilse "fresh" —
 * "Argus'ta yok, ekleyeyim mi?". TMDB bir şey bulamazsa zayıf eşleşmeye düşer (eski davranış).
 */
export async function resolveMedia(snap: ArgusSnapshot, title: string, artist: string, app: string): Promise<MediaMatch> {
  const text = `${title} ${artist}`;
  const local = matchTitle(snap, text);
  let segs = segments(title);
  // Başlık yalnızca "Bölüm 3" gibiyse dizinin adı sanatçı alanındadır
  if (!segs.length) segs = segments(artist);
  const sure: MediaMatch = { sug: local ? suggestFor(local, text, title) : null, fresh: null };
  if (local && strength(local, segs.concat(segments(artist))) >= SAME) return sure;
  // Ad yalnızca benziyor ("Avatar" ⊂ "Avatar Aang: Son Havabükücü"): TMDB doğrulamazsa gösterilmez. Dizide
  // başlıkta bölüm yazıyorsa ("Lanterns S1E8 · Bölümün adı") yine de o dizi sayılır.
  const weak: MediaMatch = local?.series && parseEpisode(text) ? sure : { sug: null, fresh: null };
  if (MUSIC_APPS.test(app)) return weak;
  const year = yearOf(title);
  // Önce bütün parçalar ("Avatar: Son Hava Bükücü - Aang"), tutmazsa yalnızca ilki
  const queries = [segs.flat(), segs[0] ?? []].filter((q, i, all) => q.join(" ").length >= 3 && all.findIndex((x) => x.join(" ") === q.join(" ")) === i);
  let best: { h: ArgusFresh; sim: number } | undefined;
  for (const q of queries) {
    const query = q.join(" ");
    let p = tmdbCache.get(query);
    if (!p) {
      p = argusTmdbSearch(query, locale()).catch((e) => (String(e).includes("nokey") ? null : []));
      tmdbCache.set(query, p);
    }
    const hits = await p;
    if (!hits) return { ...weak, nokey: true };
    // Başlıktaki yıl tutan sonuç öne geçer (aynı adlı eski film/dizi yerine)
    const score = (x: { h: ArgusFresh; sim: number }) => x.sim + (year && x.h.year === year ? 0.3 : 0);
    best = hits
      .map((h) => ({ h, sim: Math.max(0, ...h.names.map((n) => similarity(words(n), q))) }))
      .filter((x) => x.sim >= SAME)
      .sort((a, b) => score(b) - score(a) || b.h.popularity - a.h.popularity)[0];
    if (best) break;
  }
  if (!best) return weak;
  const hit = best.h;
  const names = hit.names.map(norm);
  const known =
    snap.items.find((i) => i.tmdb === hit.key) ?? snap.items.find((i) => !i.tmdb && [i.title, i.original].some((n) => n && names.includes(norm(n))));
  if (known) return { sug: suggestFor(known, text, title), fresh: null };
  // TMDB başka bir şey buldu: zayıf yerel eşleşme ("Avatar") yanlıştı. Listede olmayanı önermek için
  // başlığın tamamı o ad olmalı ya da başlıkta bölüm yazmalı: YouTube'da adı geçen her uzun video
  // ("Dune Part Two Review | Neden bu kadar iyi", "Interstellar 2014 bilimi") sorulmasın
  const whole = Math.max(0, ...hit.names.map((n) => similarity(words(n), segs.flat())));
  const episode = hit.mediaType === "tv" && !!parseEpisode(text);
  return { sug: null, fresh: whole >= FRESH_SAME || (episode && best.sim >= FRESH_SAME) || (whole >= SAME && year && hit.year === year) ? hit : null };
}

// ------------------------------------------------------------------ yazma

/** `status`: işaretlenecek durum (Argus'taki etiket); verilmezse filmde İzlendi, bölümde dokunulmaz */
export async function markWatched(item: ArgusItem, ep?: { season: number; episode: number } | null, status?: string) {
  if (useArgus.getState().busy) return;
  useArgus.setState({ busy: item.id });
  const s = useNook.getState();
  s.setBusy("argus", true);
  try {
    const r = await argusMark(item.id, dayKey(), ep?.season, ep?.episode, status);
    const what = `${ep ? `${item.title} ${epLabel(ep)}` : item.title}${status ? ` · ${status}` : ""}`;
    s.pushToast({
      kind: "argus",
      title: ep ? tt("Bölüm işaretlendi") : status ? tt("Argus'a yazıldı") : tt("Film izlendi"),
      detail: r.completed && ep ? tt("{0}: bütün bölümler bitti!", item.title) : what,
      ms: 4500,
    });
    playAntic(r.completed ? "love" : "nod");
    const sug = useArgus.getState().suggestion;
    if (sug?.itemId === item.id) answerSuggestion(sug);
  } catch (e) {
    s.pushToast({ kind: "argus", title: tt("Argus'a yazılamadı"), detail: String(e), ms: 6000 });
    playAntic("suspicious");
  } finally {
    useArgus.setState({ busy: null });
    s.setBusy("argus", false);
    await refreshArgus();
  }
}

const SKIP_KEY = "nook-argus-skip-new";
/** "Ekleme" denen içerikler (TMDB anahtarları) — bir daha sorulmaz */
function skipped(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SKIP_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

/** "Argus'ta yok" teklifine hayır */
export function skipFresh(f: ArgusFresh | null = useArgus.getState().fresh) {
  if (!f) return;
  try {
    localStorage.setItem(SKIP_KEY, JSON.stringify([...skipped().filter((k) => k !== f.key), f.key].slice(-200)));
  } catch {
    /* önemsiz */
  }
  useArgus.setState({ fresh: null });
}

/** Çalan ama Argus'ta olmayan içeriği Argus'a ekler (İzlenecek; izleyince "bitti mi?" yine sorulur) */
export async function addFresh(f: ArgusFresh) {
  if (useArgus.getState().busy) return;
  useArgus.setState({ busy: f.key });
  const s = useNook.getState();
  s.setBusy("argus", true);
  try {
    await argusTmdbAdd(f.tmdbId, f.mediaType);
    s.pushToast({ kind: "argus", title: tt("Argus'a eklendi"), detail: tt("{0} · izleyince bitti mi diye sorarım", f.title), ms: 4500 });
    playAntic("love");
    useArgus.setState({ fresh: null });
  } catch (e) {
    s.pushToast({ kind: "argus", title: tt("Argus'a eklenemedi"), detail: String(e), ms: 6000 });
    playAntic("suspicious");
  } finally {
    useArgus.setState({ busy: null });
    s.setBusy("argus", false);
    await refreshArgus();
  }
}

/** Argus başka bir yerdeyse klasörünü elle seç */
export async function chooseArgusDir() {
  const s = useNook.getState();
  const picked = await pickFolder({ directory: true, title: tt("Argus klasörünü seç") }).catch(() => null);
  if (typeof picked !== "string") return;
  const dir = await argusCheckDir(picked).catch(() => null);
  if (!dir) {
    s.pushToast({ kind: "argus", title: tt("Burada Argus yok"), detail: tt("İçinde app ve data klasörleri olan Argus klasörünü seç"), ms: 6000 });
    playAntic("suspicious");
    return;
  }
  s.updateSettings({ argusDir: dir });
  await refreshArgus();
  if (useArgus.getState().snap) {
    s.pushToast({ kind: "argus", title: tt("Argus'u buldum!"), detail: dir, ms: 4500 });
    playAntic("love");
  }
}

/** Argus'un kurulum betiğini açar; kurulunca Nook dakikada bir yoklarken kendiliğinden bulur. */
export async function installArgus() {
  const s = useNook.getState();
  try {
    await argusInstall();
    s.pushToast({ kind: "argus", title: tt("Argus kuruluyor"), detail: tt("Açılan penceredeki adımları izle"), ms: 6000 });
    playAntic("hop");
  } catch (e) {
    s.pushToast({ kind: "argus", title: tt("Argus kurulamadı"), detail: String(e), ms: 6000 });
  }
}

export async function openArgus() {
  const opened = await argusOpen().catch(() => false);
  if (!opened) useNook.getState().pushToast({ kind: "argus", title: tt("Argus zaten açık"), detail: tt("Görev çubuğundan geçebilirsin"), ms: 3500 });
}

// ------------------------------------------------------------------ beslemeler

/** Özet: açılışta, dakikada bir ve profil değişince. Günde bir kez yeni bölüm haberi. */
export function useArgusFeed() {
  const profile = useNook((s) => s.settings.argusProfile);
  const dir = useNook((s) => s.settings.argusDir);
  useEffect(() => {
    void refreshArgus().then(announceNews);
    const t = window.setInterval(() => void refreshArgus().then(announceNews), REFRESH_MS);
    return () => window.clearInterval(t);
  }, [profile, dir]);
}

/** Bugünün bölümleri başka yerde (günün özeti) gösterildi — ayrıca haber kartı çıkmasın */
export function markNewsSeen() {
  try {
    localStorage.setItem(NEWS_KEY, dayKey());
  } catch {
    /* önemsiz */
  }
}

function announceNews() {
  if (!isPrimary) return;
  const s = useNook.getState();
  const snap = useArgus.getState().snap;
  if (!snap || !s.settings.argusNews || new Date().getHours() < 8) return;
  const today = dayKey();
  // Günün özeti henüz gösterilmediyse haberi o verecek
  if (s.settings.dailySummary && s.summaryDay !== today && new Date().getHours() >= 5) return;
  try {
    if (localStorage.getItem(NEWS_KEY) === today) return;
  } catch {
    return;
  }
  const eps = todayEpisodes(snap);
  if (!eps.length) return;
  try {
    localStorage.setItem(NEWS_KEY, today);
  } catch {
    /* önemsiz */
  }
  const first = eps[0];
  s.pushToast({
    kind: "argus",
    title: tt("Bugün yeni bölüm: {0}", first.item.title),
    detail: `${epLabel(first.ep)}${first.ep.name ? ` · ${first.ep.name}` : ""}${eps.length > 1 ? tt(" · +{0} dizi daha", eps.length - 1) : ""}`,
    ms: 8000,
  });
  playAntic("surprised");
}

const TICK_MS = 5000;
/**
 * Video tam ekrandayken Nook'un penceresi örtülür ve WebView2 zamanlayıcıları dakikada bire kadar
 * yavaşlatır; her tıkta sabit 5 sn eklemek 26 dk'yı 5 dk gösteriyordu. Tıklar arası gerçek süre
 * eklenir; uykudan dönüş gibi uzun boşluklar bu kadarla sınırlanır.
 */
const MAX_STEP_MS = 90_000;
/** Kullanıcının kendi kuralı: dizi/film 15 dk izlendiyse o güne yazılır (yüzdeye bakılmaz) */
const MIN_WATCH_MS = 15 * 60_000;
/** Argus'ta olmayan içerik bu kadar izlenince eklemeyi önerir */
const FRESH_AFTER_MS = 3 * 60_000;
/** Bundan kısa videolar (fragman, klip) için önerilmez */
const FRESH_MIN_LEN_MS = 15 * 60_000;
/** Durdurulunca hemen "bitti" sayılır — yalnızca yüklenme/reklam gibi anlık takılmalar için kısa pay */
const IDLE_END_MS = 8000;

/** Bugün bölüm/film başına oynatılan süre — Nook yeniden açılsa da, duraklatıp dönülse de kaybolmaz */
const PLAYED_KEY = "nook-argus-played";
/** `asked`: cevaplanan (işaretlenen ya da "hayır" denen) — bir daha sorulmaz. `lastAsk`: son soruda izlenen süre */
type PlayedStore = { day: string; ms: Record<string, number>; asked: string[]; lastAsk?: Record<string, number> };

function loadPlayed(): PlayedStore {
  try {
    const v = JSON.parse(localStorage.getItem(PLAYED_KEY) ?? "null") as PlayedStore | null;
    // Eski kayıtta "sorulan" = cevaplanmış sayılıyordu; cevapsızlar yeniden sorulabilsin (işaretlenenleri seenToday eler)
    if (v && v.day === dayKey()) return v.lastAsk ? v : { ...v, asked: [], lastAsk: {} };
  } catch {
    /* bozuksa sıfırdan */
  }
  return { day: dayKey(), ms: {}, asked: [], lastAsk: {} };
}

function savePlayed(p: PlayedStore) {
  try {
    localStorage.setItem(PLAYED_KEY, JSON.stringify(p));
  } catch {
    /* önemsiz */
  }
}

const sugKey = (sug: ArgusSuggestion) => `${sug.itemId}:${sug.season ?? ""}:${sug.episode ?? ""}`;

/** Bugünün izleme kaydı — tek kopya, cevaplar da buraya yazılır */
let playedStore: PlayedStore | null = null;
const currentPlayed = () => {
  if (!playedStore || playedStore.day !== dayKey()) playedStore = loadPlayed();
  return playedStore;
};

/** "Bitti mi?" sorusu cevaplandı (işaretlendi ya da hayır dendi) — bu bölüm için bir daha sorma */
export function answerSuggestion(sug: ArgusSuggestion | null = useArgus.getState().suggestion) {
  if (!sug) return;
  const store = currentPlayed();
  const key = sugKey(sug);
  if (!store.asked.includes(key)) store.asked.push(key);
  savePlayed(store);
  useArgus.setState({ suggestion: null });
}
/** Bölüm olamayacak kadar kısa videolar (dizi bölümü en az 8 dk, film en az 40 dk) */
const MIN_EPISODE_MS = 8 * 60_000;
const MIN_MOVIE_MS = 40 * 60_000;
/** Başlıkta bölüm yazmayan dizi videosu ancak bu kadar uzunsa bölüm sayılır (süre bilinmiyorsa hiç) */
const MIN_GUESS_MS = 20 * 60_000;
const notAnEpisode = (text: string, durationMs: number, sug: ArgusSuggestion) =>
  EXTRA.test(text) ||
  (durationMs > 0 && durationMs < (sug.season != null ? MIN_EPISODE_MS : MIN_MOVIE_MS)) ||
  (!!sug.guess && durationMs < MIN_GUESS_MS);

// 15 dk'dan kısa bölümlerde neredeyse tamamı yeter
const needFor = (duration: number) => (duration > 0 ? Math.min(MIN_WATCH_MS, duration * 0.9) : MIN_WATCH_MS);

/**
 * Tarayıcıda/oynatıcıda çalan şeyi Argus'la eşleştirir. Yalnızca gerçekten oynarken geçen süre
 * sayılır (duraklatma sayılmaz, ileri sarma süre eklemez). 15 dk'yı geçmiş bir izleme bitince
 * (durdurulunca — beklemeden, başka şeye geçilince, jeneriğe gelince) "işaretleyeyim mi?" diye sorar.
 */
export function useArgusDetect() {
  useEffect(() => {
    if (!isPrimary || !inTauri) return;
    let store = currentPlayed();
    let cur: {
      key: string;
      sug: ArgusSuggestion;
      duration: number;
      idleSince: number | null;
      /** Jenerik arası/sonrası sahne (TMDB); bilinmiyorsa null */
      sting: { during: boolean; after: boolean } | null;
      stingWarned: boolean;
      /** Sonuna kadar izlendi (jeneriğe/sona geldi) */
      ended: boolean;
      /** Filmde en son konum (ms; oynatıcı vermediyse null) */
      pos: number | null;
    } | null = null;
    let lastText = "";
    let lastSnap: ArgusSnapshot | null = null;
    let lastMatch: MediaMatch = { sug: null, fresh: null };
    let lastTick = Date.now();

    const played = (key: string) => store.ms[key] ?? 0;

    const finish = () => {
      const c = cur;
      cur = null;
      useArgus.setState({ live: null });
      if (!c) return;
      // Filmde kaldığın yer Argus'a (bitti ise silinir) — yazma kararı önceki kayda baktıktan sonra
      void ask(c).finally(() => saveResume(c));
      // Film sonuna kadar izlendi: puan sor (tekrar izlemede de — eski puan dolu gelir, istersen değiştirirsin)
      const rk = `rate:${c.key}`;
      if (c.ended && !c.sug.season && useArgus.getState().snap?.rating && !store.asked.includes(rk)) {
        store.asked.push(rk);
        savePlayed(store);
        const item = findItem(c.sug.itemId);
        useArgus.setState({ rate: c.sug.itemId });
        const s = useNook.getState();
        s.pushToast({ kind: "argus", title: tt("{0} nasıldı?", item?.title ?? ""), detail: tt("Puan vermek için üstüme gel"), ms: 9000 });
        s.setPendingTab("argus");
      }
    };

    /** Bugün 15 dk izlendiyse Argus'a bugünün tarihiyle kendiliğinden yazar (günde bir kez) */
    const ask = async (c: NonNullable<typeof cur>) => {
      const item = findItem(c.sug.itemId);
      if (store.asked.includes(c.key)) {
        // Bugün yarım diye İzleniyor yazıldı, sonra aynı gün sonuna kadar izlendi: İzlendi olur (tarih eklenmez)
        const endKey = `end:${c.key}`;
        if (!c.ended || c.sug.season || !item || !isStatus(item, "izleniyor") || store.asked.includes(endKey)) return;
        store.asked.push(endKey);
        savePlayed(store);
        await autoWrite(c.sug, true);
        return;
      }
      // Yarım kalmış filmin sonu izlendiyse 15 dk beklenmez
      if (!item || (played(c.key) < needFor(c.duration) && !(c.ended && item.resume))) return;
      store.asked.push(c.key);
      savePlayed(store);
      // Bu bölümü bugün Argus'ta zaten işaretlemiş
      if (c.sug.season && item.series?.seenToday.includes(`${c.sug.season}-${c.sug.episode}`)) return;
      await autoWrite(c.sug, c.ended);
    };

    /** Film yarıda bırakıldı: kaldığı yer Argus'ta görünsün; sonuna kadar izlendiyse silinir */
    const saveResume = (c: NonNullable<typeof cur>) => {
      const item = findItem(c.sug.itemId);
      if (c.sug.season || !item) return;
      if (c.ended) {
        if (item.resume) void argusProgress(item.id, true).catch(() => {});
        return;
      }
      // Argus'a en son yazılan gün (aralığın bitişi): bugün yazıldıysa bugün, yoksa öncekinden devam
      const day = item.watchDates.includes(dayKey()) ? dayKey() : item.resume?.day;
      if (!day) return;
      void argusProgress(item.id, false, c.pos != null ? Math.round(c.pos) : undefined, c.duration || undefined, day)
        .then(() => refreshArgus())
        .catch(() => {});
    };

    /** Argus'ta olmayan şey birkaç dakika izlenince bir kez "ekleyeyim mi?" */
    const offerFresh = (f: ArgusFresh, step: number, duration: number) => {
      const key = `tmdb:${f.key}`;
      store.ms[key] = played(key) + step;
      savePlayed(store);
      // Kısa videolar (fragman, klip) sorulmaz
      if ((duration && duration < FRESH_MIN_LEN_MS) || played(key) < FRESH_AFTER_MS) return;
      if (store.asked.includes(key) || skipped().includes(f.key)) return;
      store.asked.push(key);
      savePlayed(store);
      useArgus.setState({ fresh: f });
      const s = useNook.getState();
      s.pushToast({
        kind: "argus",
        title: tt("{0} Argus'ta yok", `${f.title}${f.year ? ` (${f.year})` : ""}`),
        detail: tt("İzliyorsun ama listende değil · Üstüme gel, ekleyeyim"),
        ms: 9000,
      });
      s.setPendingTab("argus");
      playAntic("surprised");
    };

    /** Tanınamayan uzun bir şey izleniyor ve Argus'ta TMDB anahtarı yok: günde bir kez söyle */
    const hintNoKey = (step: number, duration: number) => {
      const key = "nokey";
      store.ms[key] = played(key) + step;
      if ((duration && duration < FRESH_MIN_LEN_MS) || played(key) < FRESH_AFTER_MS || store.asked.includes(key)) return;
      store.asked.push(key);
      savePlayed(store);
      useNook.getState().pushToast({
        kind: "argus",
        title: tt("İzlediğini tanıyamadım"),
        detail: tt("Argus'ta listende yok; bulmam için Argus › Ayarlar › Veritabanı › API'ye TMDB anahtarı gir"),
        ms: 9000,
      });
    };

    /** Jenerik geldi ve sonrasında sahne var: kapatma de (tam ekranda sol altta, değilse adada) */
    const warnSting = (c: NonNullable<typeof cur>) => {
      c.stingWarned = true;
      const item = findItem(c.sug.itemId);
      const st = c.sting;
      if (!item || !st) return;
      const detail =
        st.during && st.after
          ? tt("Biri jenerik arasında, biri en sonda · kapatma")
          : st.during
            ? tt("Jenerik arasında bir sahne var · kapatma")
            : tt("Jeneriğin en sonunda bir sahne var · sonuna kadar bekle");
      const title = st.during && st.after ? tt("Jenerik sonrası 2 sahne var") : tt("Jenerik sonrası sahne var");
      const s = useNook.getState();
      // Videonun ekranının sol altında çıkar (tam ekran şart değil)
      void songToast({ id: Date.now(), title: item.title, artist: title, cover: posterSrc(item), show: null, minute: null, line: detail, ms: 15_000 }).catch(() => {});
      if (!s.fullscreen) playAntic("surprised");
    };

    const t = window.setInterval(() => {
      const now = Date.now();
      const step = Math.min(Math.max(0, now - lastTick), MAX_STEP_MS);
      lastTick = now;
      const s = useNook.getState();
      const snap = useArgus.getState().snap;
      if (!s.settings.argusDetect || !snap) return;
      if (store.day !== dayKey()) store = currentPlayed();
      const m = s.media;
      if (m?.playing) {
        const text = `${m.title}
${m.artist}`;
        // Argus yenilenince de (az önce eklenen kayıt artık tanınsın) yeniden bak; TMDB sonuçları önbellekte
        if (text !== lastText || snap !== lastSnap) {
          if (text !== lastText) lastMatch = { sug: null, fresh: null };
          lastText = text;
          lastSnap = snap;
          void resolveMedia(snap, m.title, m.artist, m.app).then((r) => {
            if (lastText === text) lastMatch = r;
          });
        }
        const { fresh, nokey } = lastMatch;
        // Fragman, klip, inceleme ya da çok kısa video: bölüm/film sayılmaz
        const sug = lastMatch.sug && notAnEpisode(text, m.durationMs, lastMatch.sug) ? null : lastMatch.sug;
        if (fresh && !sug) offerFresh(fresh, step, m.durationMs);
        if (nokey && !sug) hintNoKey(step, m.durationMs);
        if (!sug) {
          if (cur) finish();
          return;
        }
        const key = sugKey(sug);
        if (cur?.key !== key) {
          finish();
          cur = { key, sug, duration: m.durationMs || 0, idleSince: null, sting: null, stingWarned: false, ended: false, pos: null };
          const movie = findItem(sug.itemId)?.tmdb?.match(/^movie:(\d+)$/);
          if (movie && s.settings.argusStinger) {
            const c = cur;
            void argusStingers(Number(movie[1]))
              .then((r) => {
                if (r && (r.during || r.after)) c.sting = r;
              })
              .catch(() => {});
          }
          // Argus'a eklenmeden önce izlenen süre yeni kayda geçer
          const tmdb = findItem(sug.itemId)?.tmdb;
          if (tmdb && store.ms[`tmdb:${tmdb}`]) {
            store.ms[key] = played(key) + store.ms[`tmdb:${tmdb}`];
            delete store.ms[`tmdb:${tmdb}`];
          }
        }
        store.ms[key] = played(key) + step;
        savePlayed(store);
        cur.idleSince = null;
        if (m.durationMs) cur.duration = m.durationMs;
        useArgus.setState({ live: { ...sug, playedMs: played(key), needMs: needFor(cur.duration) } });
        const pos = m.positionMs + (performance.now() - m.at);
        if (m.durationMs) cur.pos = Math.min(pos, m.durationMs);
        // Jenerik: %93'e gelince bitti say. Jenerik arası/sonrası sahnesi olan filmde jenerik gelince
        // "kapatma" denir ve film sonuna kadar (ya da durdurulana kadar) bitmiş sayılmaz.
        // Uzun filmlerde jenerik son ~9 dk (Iron Man'de 11 dk erken kalıp final sahnesine denk geldi)
        const credits = cur.duration > 60 * 60_000 ? Math.min(cur.duration * 0.95, cur.duration - 9 * 60_000) : cur.duration * 0.93;
        if (cur.sting && !cur.stingWarned && cur.duration && pos >= credits) warnSting(cur);
        if (cur.duration && pos >= cur.duration * 0.9) cur.ended = true;
        if (cur.duration && pos >= cur.duration * (cur.sting ? 0.995 : 0.93)) finish();
      } else if (cur) {
        cur.idleSince ??= Date.now();
        if (!m || Date.now() - cur.idleSince > IDLE_END_MS) finish();
      }
    }, TICK_MS);
    return () => window.clearInterval(t);
  }, []);
}

// ------------------------------------------------------------------ yan kart

/** Yan kart penceresine giden bilgi */
export interface ArgusCardData {
  visible: boolean;
  title: string;
  episode: string | null;
  poster: string | null;
  meta: string[];
  status: string | null;
  playedMs: number;
  needMs: number;
}

const CARD_GAP = 10;
/** Kartın görünen boyutu (pencerede soldan 6 px boşlukla) — açık adayla aynı boy */
export const CARD_SIZE = { width: 360, height: SIDE_CARD_H };
/** Karta en son gönderilen — kart penceresi yeni açıldıysa "hazırım" deyince yeniden gönderilir */
let lastCard: ArgusCardData | { visible: false } = { visible: false };
const sendCard = (d: ArgusCardData | { visible: false }) => {
  lastCard = d;
  return emitTo("argus-card", "nook://argus-card", d).catch(() => {});
};
if (isPrimary && inTauri) void listen("nook://argus-card-ready", () => void sendCard(lastCard));

/**
 * Ada açıkken ve Argus'taki bir şey çalarken adanın sağında afişli kart gösterir
 * (ayrı, tıklanamaz pencere — adanın içinde yer yok).
 */
export function useArgusCard(mode: IslandMode) {
  const live = useArgus((s) => s.live);
  const snap = useArgus((s) => s.snap);
  // Tam ekranda ada gizli: imleç üste gidince kart tek başına çıkmasın
  const fullscreen = useNook((s) => s.fullscreen);
  // Ada tam ekrana yayılınca yanında yer kalmaz
  const big = useNook((s) => !!s.big);
  const show = isPrimary && inTauri && mode === "expanded" && !!live && !fullscreen && !big;
  // Bölüm değişip ada daralınca/genişleyince kart da kayar
  const islandW = useNook((s) => sizeFor(s.tab, s.searching).width);
  useEffect(() => {
    if (!isPrimary || !inTauri) return;
    const item = live ? snap?.items.find((i) => i.id === live.itemId) : null;
    if (show && live && item) {
      const ep = live.season && live.episode ? item.series?.upcoming.concat(item.series.next ? [item.series.next] : []).find((e) => e.season === live.season && e.episode === live.episode) : null;
      const year = item.release?.slice(0, 4);
      const data: ArgusCardData = {
        visible: true,
        title: item.title,
        episode: live.season && live.episode ? `${epLabel(live as { season: number; episode: number })}${ep?.name ? ` · ${ep.name}` : ""}` : null,
        poster: posterSrc(item),
        meta: [year, item.runtime && !item.series ? `${item.runtime} dk` : null, item.genres.slice(0, 2).join(", ") || null, item.score ? `★ ${item.score.toFixed(1)}` : null].filter((x): x is string => !!x),
        status: item.status,
        playedMs: live.playedMs,
        needMs: live.needMs,
      };
      // Sağda yer yoksa (ada ekranın sağına taşındıysa) Rust kartı adanın soluna koyar
      const x = window.innerWidth / 2 + islandW / 2 + CARD_GAP;
      const leftEnd = window.innerWidth / 2 - islandW / 2 - CARD_GAP;
      let alive = true;
      void argusCard(true, x, ISLAND_TOP, leftEnd)
        .then((p) => {
          // İmleç karta (ve aradaki boşluğa) geçince ada kapanmasın
          if (alive) setHitExtra("argus", cardHit(p.x + 6, p.x + 6 + CARD_SIZE.width, CARD_SIZE.height, islandW));
          return sendCard(data);
        })
        .catch((e) => console.warn("[nook] argus kartı", e));
      return () => {
        alive = false;
        setHitExtra("argus", null);
      };
    }
    // Önce kart kendi çıkış animasyonunu oynasın, sonra pencere gizlensin
    void sendCard({ visible: false });
    const t = window.setTimeout(() => void argusCard(false, 0, 0, 0).catch(() => {}), 260);
    return () => window.clearTimeout(t);
  }, [show, live, snap, islandW]);
}
