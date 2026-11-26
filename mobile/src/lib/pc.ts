/**
 * PC'deki Nook'la konuşma. Eşleşmede QR'dan gelen gizli anahtarla her istek imzalanır
 * (bkz. src-tauri/src/remote.rs):
 *   x-nook-ts:  unix milisaniye
 *   x-nook-sig: hex(HMAC-SHA256(anahtar, "{ts}\n{METHOD}\n{yol}\n" + gövde))
 *   x-nook-sig-head: hex(HMAC-SHA256(anahtar, "head\n{ts}\n{METHOD}\n{yol}\n{gövde uzunluğu}"))
 * Başlık imzası yalnızca PC anlıyorsa gönderilir (/v1/hello → head; eski PC tarayıcının ön isteğinde bu başlığı reddeder).
 * PC'nin birden çok adresi olabilir (Tailscale + ev ağı): son çalışan önce denenir; o yanıt vermezse
 * bütün adresler aynı anda yoklanır (imzasız /v1/hello) ve ilk yanıt veren kullanılır.
 */
import { native } from "./native";
import type { SetupReport } from "@nook/lib/wakeGuide";

export interface Pairing {
  name: string;
  hosts: string[];
  port: number;
  /** base64url, 32 bayt */
  key: string;
  /** Wake-on-LAN için */
  mac: string;
  /** Evin internet adresi: dışarıdan açarken uyandırma paketi buraya da gider (modem PC'ye iletir) */
  wan?: string;
  /** En son yanıt veren adres */
  lastHost?: string;
  /** PC başlık imzasını anlıyor (yeni PC sürümü) */
  head?: boolean;
}

export interface Stats {
  cpu: number;
  memUsed: number;
  memTotal: number;
  netDown: number;
  netUp: number;
  diskUsed: number;
  diskTotal: number;
  battery: { percent: number; charging: boolean } | null;
  gpu?: number | null;
}

export interface Status {
  name: string;
  version: string;
  locked: boolean;
  uptimeSec: number;
  stats: Stats | null;
  mac: string | null;
  /** PC'nin şu anki adresleri (Tailscale + ev ağı; eski PC sürümlerinde yok) */
  hosts?: string[];
  /** Evin internet adresi (PC'de Tailscale varsa) */
  wan?: string | null;
  /** PC'deki Nook'un rengi, adı ve görünümü (eski PC sürümlerinde yok) */
  nook?: { color?: string; name?: string; look?: unknown; argusProfile?: string } | null;
  /** Soldan sağa; ekran görüntüsünde bu sırayla istenir (eski PC sürümlerinde yok) */
  monitors?: { width: number; height: number; primary: boolean }[];
  /** Ekran telefondan kapatıldı ve o zamandan beri PC'de kimse dokunmadı */
  screenOff?: boolean;
  /** PC'de Claude Code varsa: bekleyen onay ve çalışan oturum sayısı (eski PC sürümlerinde yok) */
  claude?: { asks: number; working: number; sessions: number } | null;
  /** PC'de Argus kurulu mu (eski PC sürümlerinde yok) */
  argus?: boolean;
  /** Uzaktan kontrol PC'de açılmış mı (eski PC sürümlerinde yok) */
  control?: boolean;
  /** Zamanlı kapatma kuruluysa ne zaman ve ne yapacağı (eski PC sürümlerinde yok) */
  powerTimer?: PowerTimer | null;
  /** Gizlilik kalkanı şu an açık mı (eski PC sürümlerinde yok) */
  shield?: boolean;
  /** Su takibi durumu */
  water?: { due: boolean; nextAt: number | null; last: number; count?: number; goal?: number; /** Hatırlatma aralığı (dk); 0: PC'de su hatırlatması kapalı */ every?: number } | null;
  /** Sağlıklı alışkanlıklar listesi */
  habits?: { id: string; title: string; desc: string; icon: string; color: string; intervalMin: number; targetDaily: number; enabled: boolean; lastDoneAt: number }[];
}

export type TimerAction = "shutdown" | "restart" | "sleep";
export interface PowerTimer {
  at: number;
  action: TimerAction;
  from: "pc" | "phone";
}

/** Ekran görüntüsü hedefi: ekranın sırası ya da hepsi birlikte */
export type ShotTarget = number | "all";

export type PowerAction = "shutdown" | "restart" | "sleep" | "lock" | "screen-off" | "screen-on";

const STORE = "nook.pairing";

export function loadPairing(): Pairing | null {
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? (JSON.parse(raw) as Pairing) : null;
  } catch {
    return null;
  }
}

export function savePairing(p: Pairing | null) {
  try {
    if (p) localStorage.setItem(STORE, JSON.stringify(p));
    else localStorage.removeItem(STORE);
  } catch {
    /* depolama kapalıysa bu oturumla sınırlı kalır */
  }
  // Bildirim servisi ve paylaşım uygulama kapalıyken de PC'ye ulaşabilsin (Android tarafı)
  try {
    native?.setPairing(p ? JSON.stringify(p) : "");
  } catch {
    /* önizleme */
  }
}

/** "nook://pair?v=1&n=…&h=100.1.2.3,192.168.1.5&p=47391&k=…&m=AA:BB:…" */
export function parsePairUrl(text: string): Pairing | null {
  const t = text.trim();
  if (!t.startsWith("nook://pair?")) return null;
  const q = new URLSearchParams(t.slice("nook://pair?".length));
  const hosts = (q.get("h") ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  const key = q.get("k") ?? "";
  const port = Number(q.get("p") ?? 0);
  if (!hosts.length || key.length < 40 || !port) return null;
  return { name: q.get("n") || "PC", hosts, port, key, mac: q.get("m") ?? "" };
}

function b64urlBytes(s: string) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

const keys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string) {
  let k = keys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey("raw", b64urlBytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keys.set(secret, k);
  }
  return k;
}

async function sign(secret: string, ts: string, method: string, path: string, body: Uint8Array) {
  const head = new TextEncoder().encode(`${ts}\n${method}\n${path}\n`);
  const msg = new Uint8Array(head.length + body.length);
  msg.set(head);
  msg.set(body, head.length);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), msg));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Gövdeden önce doğrulanan başlık imzası: yol ve gövdenin uzunluğu */
async function signHead(secret: string, ts: string, method: string, path: string, len: number) {
  const msg = new TextEncoder().encode(`head\n${ts}\n${method}\n${path}\n${len}`);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), msg));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const CLOCK_MSG =
  "Bilgisayarın ya da telefonun saati yanlış. İkisinde de saati otomatik ayarla (bilgisayarda Ayarlar › Saat ve dil › Saati otomatik ayarla), sonra yeniden dene. Kodu yeniden okutmana gerek yok.";

export class PcError extends Error {
  constructor(
    message: string,
    /** offline: hiçbir adres yanıt vermedi; auth: eşleşme geçersiz; clock: PC ile telefonun saati çok farklı */
    readonly kind: "offline" | "auth" | "clock" | "server",
    /** PC'nin döndürdüğü HTTP kodu (yanıt geldiyse) */
    readonly status?: number,
  ) {
    super(message);
  }
}

async function attempt(p: Pairing, host: string, method: string, path: string, body: Uint8Array, timeoutMs: number, type: string) {
  const ts = String(Date.now());
  const sig = await sign(p.key, ts, method, path, body);
  const head: Record<string, string> = p.head ? { "x-nook-sig-head": await signHead(p.key, ts, method, path, body.length) } : {};
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(`http://${host}:${p.port}${path}`, {
      method,
      headers: { "x-nook-ts": ts, "x-nook-sig": sig, ...head, ...(body.length ? { "content-type": type } : {}) },
      body: body.length ? (body as Uint8Array<ArrayBuffer>) : undefined,
      signal: ctl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

const HELLO_MS = 2200;

/** İmzasız "orada mısın": PC açık ve Nook köprüsü çalışıyorsa hemen yanıt verir */
async function hello(p: Pairing, host: string) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), HELLO_MS);
  try {
    const r = await fetch(`http://${host}:${p.port}/v1/hello`, { signal: ctl.signal });
    if (!r.ok) return false;
    // PC başlık imzasını anlıyor mu (PC güncellenince / eskiye dönünce değişebilir)
    const head = await r.json().then((j: { head?: boolean }) => !!j.head).catch(() => false);
    if (head !== !!p.head) {
      p.head = head;
      savePairing(p);
    }
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

let probing: Promise<string | null> | null = null;

/**
 * Bütün adresleri aynı anda yoklar; ilk yanıt vereni hatırlar. Evdeyken ev ağı adresi, dışarıdayken
 * Tailscale'inki kazanır; eski "son çalışan" adres yüzünden saniyelerce beklenmez.
 */
export function findHost(p: Pairing): Promise<string | null> {
  if (import.meta.env.DEV && p.key === "demo") return Promise.resolve(p.hosts[0]);
  if (probing) return probing;
  probing = new Promise<string | null>((resolve) => {
    let left = p.hosts.length;
    if (!left) resolve(null);
    for (const h of p.hosts)
      void hello(p, h).then((ok) => {
        if (ok) resolve(h);
        else if (--left === 0) resolve(null);
      });
  }).then((h) => {
    probing = null;
    if (h && p.lastHost !== h) {
      p.lastHost = h;
      savePairing(p);
    }
    return h;
  });
  return probing;
}

/** İmzalı istek. Son çalışan adres yanıt vermezse diğerlerine geçer. `json` bayt dizisiyse olduğu gibi gönderilir. */
export async function request(p: Pairing, method: "GET" | "POST", path: string, json?: unknown, timeoutMs = 3500): Promise<Response> {
  const raw = json instanceof Uint8Array;
  const body = raw ? json : json === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(json));
  const type = raw ? "application/octet-stream" : "application/json";
  let host = p.lastHost ?? (await findHost(p));
  if (!host) throw new PcError("PC'ye ulaşılamıyor", "offline");
  for (let round = 0; round < 3; round++) {
    let res: Response;
    try {
      res = await attempt(p, host, method, path, body, timeoutMs, type);
    } catch {
      // Bu adres yanıt vermedi: hangisinin çalıştığına bak
      const alive = await findHost(p);
      if (!alive) throw new PcError("PC'ye ulaşılamıyor", "offline");
      if (alive === host) {
        // PC orada ama bu istek zaman aşımına uğradı: okuma bir kez daha denenir, yazma tekrarlanmaz
        if (method === "GET" && round === 0) continue;
        throw new PcError("PC yanıt vermedi, bir daha dene", "server");
      }
      // Yazma isteği eski adrese ulaşmış olabilir: o adres hâlâ yanıt veriyorsa tekrarlama
      if (method === "POST" && (await hello(p, host))) throw new PcError("PC yanıt vermedi, bir daha dene", "server");
      host = alive;
      continue;
    }
    if (res.status === 401) {
      // Saat farkında eşleşme sağlam: kodu yeniden okutmak işe yaramaz, saati düzeltmek gerekir
      const why = await res.json().then((j: { error?: string }) => j.error ?? "").catch(() => "");
      if (why.includes("saat")) throw new PcError(CLOCK_MSG, "clock");
      // PC başlık imzası istiyor ama telefon henüz bilmiyordu: bir kez de imzalı dene
      if (why.includes("başlık") && !p.head) {
        p.head = true;
        savePairing(p);
        continue;
      }
      throw new PcError("Eşleşme geçersiz: PC'de kodu yeniden okut.", "auth");
    }
    if (!res.ok) {
      const msg = await res.json().then((j: { error?: string }) => j.error).catch(() => null);
      throw new PcError(msg ?? `PC hata verdi (${res.status})`, "server", res.status);
    }
    return res;
  }
  throw new PcError("PC'ye ulaşılamıyor", "offline");
}

// ---------------------------------------------------------------- Çevrimdışı önbellek

/** PC kapalıyken de gösterilsin diye son görülen veri (notlar, pano, Hum, Argus, kurulum raporu) */
export function cached<T>(name: string): T | null {
  try {
    const raw = localStorage.getItem(`nook.cache.${name}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function cache(name: string, value: unknown) {
  try {
    localStorage.setItem(`nook.cache.${name}`, JSON.stringify(value));
  } catch {
    /* yer yoksa önbelleksiz devam */
  }
}

/** Uzaktan açma ve bağlantı hazırlığı; PC kapalıyken saklanan son rapor gösterilir */
export const getSetup = (p: Pairing) =>
  (import.meta.env.DEV && p.key === "demo"
    ? Promise.resolve<SetupReport>({
        at: Date.now(),
        bridge: true,
        wol: { adapter: "Realtek PCIe GbE", wired: true, fastStartup: false, magicPacket: true, wakeArmed: true, vendor: "ASUSTeK COMPUTER INC.", model: "PRIME B450M-K II", laptop: false, modernStandby: false, autoLogon: false },
        outside: { tailscaleInstalled: true, tailscaleUp: true, firewall: true, lanIp: "192.168.1.5", mac: "58:11:22:DB:FC:60", wan: "213.14.176.118", tailscaleState: "running" },
        wake: { on: true, upnp: false, target: null, externalIp: null, cgnat: false, error: null, router: "TP-Link EX530v", gateway: "192.168.1.1" },
      })
    : request(p, "GET", "/v1/setup", undefined, 15000).then((r) => r.json() as Promise<SetupReport>)
  ).then((s) => {
      cache("setup", s);
      return s;
    });

/** Telefondan PC'ye dosya (İndirilenler › Nook Mobil; to=shots: Resimler › Ekran görüntüleri) */
export const sendFile = (p: Pairing, name: string, bytes: Uint8Array, to?: "shots") =>
  request(p, "POST", `/v1/file?name=${encodeURIComponent(name)}${to ? `&to=${to}` : ""}`, bytes, 60000).then((r) => r.json() as Promise<{ path: string }>);

/** Geliştirme önizlemesi (?demo=home): PC'ye bağlanmadan örnek verilerle */
export const DEMO_PAIRING: Pairing = { name: "LUKO-PC", hosts: ["100.101.7.12", "192.168.1.34"], port: 47391, key: "demo", mac: "" };
const DEMO_STATUS: Status = {
  name: "LUKO-PC",
  version: "0.2.55",
  locked: false,
  uptimeSec: 3 * 3600 + 25 * 60,
  mac: null,
  monitors: [
    { width: 1920, height: 1080, primary: true },
    { width: 1920, height: 1080, primary: false },
  ],
  stats: { cpu: 18, memUsed: 11.4 * 1024 ** 3, memTotal: 32 * 1024 ** 3, netDown: 0, netUp: 0, diskUsed: 610 * 1024 ** 3, diskTotal: 1000 * 1024 ** 3, battery: null },
  claude: { asks: 1, working: 1, sessions: 2 },
  control: true,
  powerTimer: null,
  shield: false,
  water: { due: false, nextAt: null, last: 0, count: 5, goal: 8, every: 60 },
};

export const getStatus = (p: Pairing) =>
  import.meta.env.DEV && p.key === "demo" ? Promise.resolve(DEMO_STATUS) : request(p, "GET", "/v1/status").then((r) => r.json() as Promise<Status>);

export const power = (p: Pairing, action: PowerAction) => request(p, "POST", "/v1/power", { action }).then(() => undefined);

/** Zamanlı kapatma: `at` (ms) ile kur, null ile iptal et */
export const setPowerTimer = (p: Pairing, at: number | null, action: TimerAction = "shutdown") =>
  import.meta.env.DEV && p.key === "demo"
    ? Promise.resolve(at ? ({ at, action, from: "phone" } as PowerTimer) : null)
    : request(p, "POST", "/v1/power/timer", { at, action }).then((r) => r.json() as Promise<{ timer: PowerTimer | null }>).then((j) => j.timer);

/** Gizlilik kalkanını aç / kapat */
export const setShield = (p: Pairing, on: boolean) =>
  import.meta.env.DEV && p.key === "demo" ? Promise.resolve() : request(p, "POST", "/v1/shield", { on }).then(() => undefined);

/** Ekran görüntüsü (JPEG) */
export const screenshot = (p: Pairing, target?: ShotTarget) =>
  request(p, "GET", target === undefined ? "/v1/screenshot" : `/v1/screenshot?m=${target}`, undefined, 12000).then((r) => r.blob());

// ---------------------------------------------------------------- Medya

export interface NowPlaying {
  title: string;
  artist: string;
  album: string;
  app: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  trackKey: string;
  hasArt: boolean;
}

export interface MediaState {
  media: NowPlaying | null;
  /** 0-1; ölçülemiyorsa yok */
  volume: number | null;
  muted: boolean;
}

export const getMedia = (p: Pairing) =>
  import.meta.env.DEV && p.key === "demo"
    ? Promise.resolve<MediaState>({
        media: { title: "Blinding Lights", artist: "The Weeknd", album: "After Hours", app: "Spotify", playing: true, positionMs: 74_000, durationMs: 200_000, trackKey: "demo", hasArt: false },
        volume: 0.42,
        muted: false,
      })
    : request(p, "GET", "/v1/media").then((r) => r.json() as Promise<MediaState>);
export const mediaAction = (p: Pairing, body: { action: "toggle" | "next" | "prev" } | { volume: number } | { muted: boolean } | { seek: number }) =>
  request(p, "POST", "/v1/media", body).then(() => undefined);
export const mediaArt = (p: Pairing) =>
  request(p, "GET", "/v1/media/art", undefined, 8000)
    .then((r) => r.blob())
    .then((b) => URL.createObjectURL(b));

// ---------------------------------------------------------------- Argus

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
  /** "/medya/…" — argusImage ile alınır */
  poster: string | null;
  recent: number | null;
  watchDates: string[];
  series: {
    aired: number;
    seen: number;
    position: number;
    next: ArgusEp | null;
    latest: ArgusEp | null;
    upcoming: ArgusEp[];
    lastSeen: string | null;
    seenToday: string[];
  } | null;
  tmdb: string | null;
}

export interface ArgusSummary {
  profiles: string[];
  profile: string;
  profileId: string;
  boardId: string;
  running: boolean;
  items: ArgusItem[];
  statuses: string[];
}

export interface TmdbHit {
  key: string;
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: string | null;
  poster: string | null;
}

/** Telefonun yerel günü (YYYY-MM-DD) — Argus izleme tarihleri bununla yazılır */
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const demoItem = (id: string, title: string, kind: string, series?: [number, number, number, number, string]): ArgusItem => ({
  id, title, original: null, status: series ? "İzleniyor" : "İzlenecek", kind, genres: ["Dram"], release: "2024-01-01", runtime: null, score: null, poster: null, recent: null, watchDates: [], tmdb: null,
  series: series ? { aired: series[0], seen: series[1], position: series[1], next: { season: series[2], episode: series[3], name: series[4], date: null }, latest: null, upcoming: [], lastSeen: "2026-10-09", seenToday: [] } : null,
});

export const argusSummary = (p: Pairing): Promise<ArgusSummary> =>
  import.meta.env.DEV && p.key === "demo"
    ? Promise.resolve({
        profiles: ["Luko"], profile: "Luko", profileId: "demo", boardId: "demo", running: false, statuses: [],
        items: [demoItem("1", "Kaos Show", "Dizi", [24, 13, 1, 14, "Yeni Sezon"]), demoItem("2", "Severance", "Dizi", [19, 9, 2, 1, "Hello, Ms. Cobel"]), demoItem("3", "Dune: Part Two", "Film")],
      })
    : request(p, "GET", `/v1/argus/summary?today=${today()}`, undefined, 30000)
        .then((r) => r.json() as Promise<ArgusSummary>)
        .then((s) => (cache("argus", s), s));

/** Bölümü (season/episode) ya da filmi (ikisi de yoksa) bugün izlendi yapar */
export const argusMark = (p: Pairing, rowId: string, season?: number, episode?: number) =>
  request(p, "POST", "/v1/argus/mark", { rowId, season, episode, today: today() }, 40000).then(
    (r) => r.json() as Promise<{ completed: boolean; booted: boolean }>,
  );

export const argusSearch = (p: Pairing, query: string) =>
  request(p, "POST", "/v1/argus/search", { query, lang: "tr-TR" }, 20000).then((r) => r.json() as Promise<TmdbHit[]>);

export const argusAdd = (p: Pairing, tmdbId: number, mediaType: string) =>
  request(p, "POST", "/v1/argus/add", { tmdbId, mediaType }, 70000).then((r) => r.json() as Promise<{ rowId: string }>);

/** Argus'un kendi API'si (PC üzerinden): path "/api/…" */
export function argusApi<T>(p: Pairing, method: "GET" | "POST", path: string, body?: unknown) {
  return request(p, method, `/v1/argus/proxy${encodeURI(path)}`, body, 40000).then((r) => r.json() as Promise<T>);
}

/** Argus görseli ("/medya/…") → blob URL; aynı görsel bir kez indirilir */
const images = new Map<string, Promise<string>>();
export function argusImage(p: Pairing, path: string) {
  let u = images.get(path);
  if (!u) {
    u = request(p, "GET", `/v1/argus/proxy${encodeURI(path)}`, undefined, 20000)
      .then((r) => r.blob())
      .then((b) => URL.createObjectURL(b));
    u.catch(() => images.delete(path));
    images.set(path, u);
  }
  return u;
}

// ---------------------------------------------------------------- Bölümler

export interface ArgusSeason {
  season: number;
  name: string | null;
  episodes: { episode: number; name: string | null; airDate: string | null }[];
}

export const argusEpisodes = (p: Pairing, rowId: string) =>
  import.meta.env.DEV && p.key === "demo"
    ? Promise.resolve({
        seasons: [1, 2].map((s) => ({ season: s, name: `${s}. Sezon`, episodes: Array.from({ length: 8 }, (_, i) => ({ episode: i + 1, name: `Bölüm ${i + 1}`, airDate: s === 2 && i > 5 ? "2099-01-01" : "2024-01-01" })) })),
        seen: ["1-1", "1-2", "1-3", "1-4", "1-5", "1-6", "1-7", "1-8", "2-1"],
      })
    : request(p, "GET", `/v1/argus/episodes?rowId=${encodeURIComponent(rowId)}`, undefined, 20000).then((r) => r.json() as Promise<{ seasons: ArgusSeason[]; seen: string[] }>);

/** Bölümleri tek seferde izlendi yapar / işaretini kaldırır: [sezon, bölüm] */
export const argusSetEpisodes = (p: Pairing, rowId: string, add: [number, number][], remove: [number, number][]) =>
  request(p, "POST", "/v1/argus/episodes", { rowId, add, remove, today: today() }, 40000).then((r) => r.json() as Promise<{ completed: boolean }>);

// ---------------------------------------------------------------- PC'yi açma

/** Wake-on-LAN: ev ağına yayın; modemde yönlendirme varsa evin internet adresine de (dışarıdan açma) */
export async function wakePc(p: Pairing, mac?: string | null, again = true) {
  const m = mac || p.mac;
  if (!m) throw new Error("PC'nin ağ kartı adresi bilinmiyor: PC açıkken uygulamayı bir kez aç.");
  const { invoke } = await import("@tauri-apps/api/core");
  const send = () => invoke<number>("wake_pc", { mac: m, hosts: p.hosts, wan: p.wan ?? null });
  await send();
  // Tek gönderim kaybolabiliyor (telefonun Wi-Fi'ı o an uykudaydı, modem paketi düşürdü): yarım dakika
  // boyunca birkaç kez daha. PC açıkken gelen fazladan paketin zararı yok.
  if (again) for (const ms of [2500, 7000, 15000, 30000]) window.setTimeout(() => void send().catch(() => {}), ms);
}

export interface WakeTestResult {
  at: number;
  listening: boolean;
  /** PC'ye ulaşan paketlerin yolu: 1 ev ağı, diğerleri evin internet adresindeki dış port */
  arrived: number[];
}

/**
 * Dışarıdan açmayı sınar (PC açıkken, telefon mobil verideyken): PC uyandırma portunu dinlemeye başlar,
 * telefon paketi her yoldan gönderir, birkaç saniye sonra hangi yolun PC'ye ulaştığı sorulur.
 */
export async function wakeTest(p: Pairing, mac?: string | null): Promise<WakeTestResult | null> {
  await request(p, "POST", "/v1/wake/test", {});
  await wakePc(p, mac, false);
  await new Promise((r) => setTimeout(r, 3000));
  return request(p, "GET", "/v1/wake/test").then((r) => r.json() as Promise<WakeTestResult | null>);
}

// ---------------------------------------------------------------- Uzaktan kontrol

export interface RcFrame {
  /** Ekran değişmediyse yok */
  blob: Blob | null;
  hash: string;
  /** İmlecin bu ekrandaki yeri (0–1); başka ekrandaysa yok */
  cursor: [number, number] | null;
  locked: boolean;
}

/** Sıradaki kare: ekran değişene kadar (en çok ~1 sn) bekler; değişmediyse görüntüsüz döner */
export async function rcFrame(p: Pairing, m: number, w: number, q: number, last: string): Promise<RcFrame> {
  if (DEMO(p)) return demoFrame(m, last);
  const r = await request(p, "GET", `/v1/rc/frame?m=${m}&w=${w}&q=${q}&h=${last || 0}`, undefined, 8000);
  const c = (r.headers.get("x-nook-cursor") ?? "").split(",").map(Number);
  return {
    blob: r.status === 200 ? await r.blob() : null,
    hash: r.headers.get("x-nook-hash") ?? "",
    cursor: c.length === 2 && c.every((n) => Number.isFinite(n)) ? [c[0], c[1]] : null,
    locked: r.headers.get("x-nook-locked") === "1",
  };
}

export type RcEvent =
  | { t: "move"; x: number; y: number }
  | { t: "down" | "up"; b: "l" | "r" | "m" }
  | { t: "wheel"; dy?: number; dx?: number }
  | { t: "text"; s: string }
  | { t: "key"; k: string; mods?: string[] };

export const rcInput = (p: Pairing, m: number, ev: RcEvent[]) =>
  DEMO(p) ? (console.log("[rc]", m, JSON.stringify(ev)), Promise.resolve(new Response("{}"))) : request(p, "POST", "/v1/rc/input", { m, ev }, 5000);

/** Önizleme: masaüstüne benzeyen sahte bir kare, sonra "değişmedi" */
async function demoFrame(m: number, last: string): Promise<RcFrame> {
  if (last) {
    await new Promise((r) => setTimeout(r, 1000));
    return { blob: null, hash: last, cursor: [0.42, 0.37], locked: false };
  }
  const c = new OffscreenCanvas(1280, 720);
  const g = c.getContext("2d")!;
  const bg = g.createLinearGradient(0, 0, 1280, 720);
  bg.addColorStop(0, m ? "#3a1f5c" : "#0b3d6e");
  bg.addColorStop(1, "#091018");
  g.fillStyle = bg;
  g.fillRect(0, 0, 1280, 720);
  g.fillStyle = "#f3f3f3";
  g.fillRect(180, 90, 760, 470);
  g.fillStyle = "#2b2b2b";
  g.fillRect(180, 90, 760, 34);
  g.fillStyle = "#222";
  g.font = "28px sans-serif";
  g.fillText("Belge.txt - Not Defteri", 200, 170);
  g.fillStyle = "#1e1e1e";
  g.fillRect(0, 672, 1280, 48);
  for (let i = 0; i < 6; i++) {
    g.fillStyle = ["#3d8bff", "#ffd23f", "#3fbfa5", "#f0545c", "#8f6bff", "#f2a33a"][i];
    g.fillRect(520 + i * 42, 680, 32, 32);
  }
  return { blob: await c.convertToBlob({ type: "image/jpeg", quality: 0.8 }), hash: "demo", cursor: [0.42, 0.37], locked: false };
}

// ---------------------------------------------------------------- Pano ve Not

export interface PcClip {
  id: string;
  kind: "text" | "image" | "files";
  /** Metin; görselde "1920×1080", dosyalarda adlar */
  text: string;
  color: string | null;
  at: number;
  app: string | null;
  pinned: boolean;
  files: number;
}

export interface PcPad {
  id: string;
  title: string;
  text: string;
  at: number;
}

const DEMO = (p: Pairing) => import.meta.env.DEV && p.key === "demo";

export const getClips = (p: Pairing) =>
  DEMO(p)
    ? Promise.resolve([
        { id: "a", kind: "text", text: "https://github.com/lukosovian/Nook", color: null, at: Date.now() - 60_000, app: "Chrome", pinned: true, files: 0 },
        { id: "b", kind: "text", text: "#3D8BFF", color: "#3D8BFF", at: Date.now() - 300_000, app: "Figma", pinned: false, files: 0 },
        { id: "c", kind: "text", text: "Yarın 10:00'da toplantı, sunumu unutma", color: null, at: Date.now() - 3_600_000, app: "Teams", pinned: false, files: 0 },
        { id: "d", kind: "files", text: "rapor.pdf, tablo.xlsx", color: null, at: Date.now() - 7_200_000, app: "Gezgin", pinned: false, files: 2 },
      ] as PcClip[])
    : request(p, "GET", "/v1/clips")
        .then((r) => r.json().then((j: { clips: PcClip[] | null }) => j.clips ?? []))
        .then((c) => (cache("clips", c), c));

export const clipImage = (p: Pairing, id: string) =>
  request(p, "GET", `/v1/clips/image?id=${encodeURIComponent(id)}`, undefined, 15000)
    .then((r) => r.blob())
    .then((b) => URL.createObjectURL(b));

// ---------------------------------------------------------------- Raf

export interface ShelfItem {
  id: string;
  name: string;
  ext: string;
  size: number;
  isDir: boolean;
  isImage: boolean;
  pinned: boolean;
  addedAt: number;
}

export const getShelf = (p: Pairing) =>
  DEMO(p)
    ? Promise.resolve([
        { id: "a", name: "sunum.pdf", ext: "pdf", size: 2_400_000, isDir: false, isImage: false, pinned: true, addedAt: Date.now() - 60_000 },
        { id: "b", name: "IMG_2041.jpg", ext: "jpg", size: 3_100_000, isDir: false, isImage: true, pinned: false, addedAt: Date.now() - 600_000 },
        { id: "c", name: "Projeler", ext: "", size: 0, isDir: true, isImage: false, pinned: false, addedAt: Date.now() - 3_600_000 },
        { id: "d", name: "tablo.xlsx", ext: "xlsx", size: 84_000, isDir: false, isImage: false, pinned: false, addedAt: Date.now() - 7_200_000 },
      ] as ShelfItem[])
    : request(p, "GET", "/v1/shelf")
        .then((r) => r.json().then((j: { items: ShelfItem[] | null }) => j.items ?? []))
        .then((c) => (cache("shelf", c), c));

const THUMBS = "nook.thumbs";
const MAX_THUMBS = 60;

/** Küçük resim önbelleği (data URL; en yeni MAX_THUMBS tane): her açılışta yeniden indirilmesin */
let thumbs: Map<string, string> | null = null;
function thumbCache(): Map<string, string> {
  if (!thumbs) {
    try {
      thumbs = new Map(Object.entries(JSON.parse(localStorage.getItem(THUMBS) ?? "{}") as Record<string, string>));
    } catch {
      thumbs = new Map();
    }
  }
  return thumbs;
}

const thumbKey = (i: ShelfItem) => `${i.id}:${i.size}:${i.addedAt}`;

/** Önbellekteki küçük resim (PC kapalıyken de) */
export const cachedShelfThumb = (i: ShelfItem) => thumbCache().get(thumbKey(i)) ?? null;

function blobDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

/** Görseli telefonda küçültür (küçük resim ucu olmayan eski PC için) */
async function shrink(b: Blob, size = 256): Promise<Blob> {
  const img = await createImageBitmap(b);
  const k = Math.min(1, size / Math.max(img.width, img.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c.convertToBlob({ type: "image/jpeg", quality: 0.78 });
}

/** Raftaki görselin küçük resmi: önbellekte yoksa PC'den (~256 px); dosya değişince (boyut, eklenme) yeniden */
export async function shelfThumb(p: Pairing, i: ShelfItem): Promise<string> {
  const key = thumbKey(i);
  const hit = thumbCache().get(key);
  if (hit) return hit;
  let blob: Blob;
  try {
    blob = await request(p, "GET", `/v1/shelf/thumb?id=${encodeURIComponent(i.id)}`, undefined, 15000).then((r) => r.blob());
  } catch (e) {
    // Eski PC: dosyanın kendisi indirilip telefonda küçültülür (çok büyükse hiç indirilmez)
    if (!(e instanceof PcError && e.message === "bilinmeyen istek") || i.size > 8 * 1024 * 1024) throw e;
    blob = await shrink(await request(p, "GET", `/v1/shelf/file?id=${encodeURIComponent(i.id)}`, undefined, 15000).then((r) => r.blob()));
  }
  const url = await blobDataUrl(blob);
  const cache = thumbCache();
  cache.set(key, url);
  // En eskiler atılır (Map ekleme sırasını korur)
  for (const k of [...cache.keys()].slice(0, Math.max(0, cache.size - MAX_THUMBS))) cache.delete(k);
  try {
    localStorage.setItem(THUMBS, JSON.stringify(Object.fromEntries(cache)));
  } catch {
    /* yer yoksa önbelleksiz */
  }
  return url;
}

export const removeShelf = (p: Pairing, id: string) => request(p, "POST", "/v1/shelf", { op: "remove", id }).then(() => undefined);

/** Metni PC'nin panosuna yazar */
export const sendToPcClipboard = (p: Pairing, text: string) => request(p, "POST", "/v1/clips", { text }).then(() => undefined);

export const getNotes = (p: Pairing) =>
  DEMO(p)
    ? Promise.resolve({ pads: [{ id: "n1", title: "Not 1", text: "- süt\n- ekmek\n- **pil** al", at: 0 }, { id: "n2", title: "Fikirler", text: "Nook için telefon uygulaması", at: 0 }], padId: "n1" })
    : request(p, "GET", "/v1/notes")
        .then((r) => r.json() as Promise<{ pads: PcPad[] | null; padId: string | null }>)
        .then((n) => (cache("notes", n), n));

export type NoteOp = { op: "set"; id: string; text: string } | { op: "add"; title?: string; id?: string } | { op: "remove"; id: string } | { op: "rename"; id: string; title: string };

export const noteOp = (p: Pairing, op: NoteOp) => request(p, "POST", "/v1/notes", op).then((r) => r.json() as Promise<{ ok: boolean; id: string | null }>);

/** Telefonun panosu (Tauri eklentisi; tarayıcı önizlemesinde navigator.clipboard) */
/** Nook'un görünümünü (gövde, doku, aksesuarlar) ve rengini PC'de değiştir */
export const setLook = (p: Pairing, look: unknown, color: string) => request(p, "POST", "/v1/look", { look, color }).then(() => undefined);

// ---------------------------------------------------------------- Claude Code

export type ClaudeState = "working" | "waiting" | "done" | "idle";

export interface ClaudeSessionInfo {
  id: string;
  project: string;
  state: ClaudeState;
  /** Şu an ne yapıyor: "Düzenliyor · Panels.tsx" */
  action: string;
  prompt: string;
  reply: string;
  updatedAt: number;
  turnAt: number;
  edits: number;
  commands: number;
  files: string[];
}

export interface ClaudeQuestionInfo {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: { label: string; description?: string }[];
}

export interface ClaudeAskInfo {
  askId: number;
  session: string;
  project: string;
  tool: string;
  title: string;
  detail: string;
  questions: ClaudeQuestionInfo[] | null;
  canAlways: boolean;
  /** "Her zaman"da eklenecek kural */
  rule?: string;
  /** Komutun tamamı */
  code?: string;
  at: number;
}

export interface ClaudeWindow {
  usedPct: number;
  resetsAt: number;
}

export interface ClaudeInfo {
  present: boolean;
  hooked: boolean;
  sessions: ClaudeSessionInfo[];
  asks: ClaudeAskInfo[];
  plan: { fiveHour?: ClaudeWindow; sevenDay?: ClaudeWindow; updatedAt: number } | null;
}

const DEMO_CLAUDE: ClaudeInfo = {
  present: true,
  hooked: true,
  sessions: [
    { id: "a", project: "Nook", state: "waiting", action: "Onay bekliyor · npm run build", prompt: "Telefona Claude bölümünü ekle", reply: "", updatedAt: Date.now() - 20_000, turnAt: Date.now() - 6 * 60_000, edits: 7, commands: 3, files: ["Claude.tsx", "remote.rs", "pc.ts"] },
    { id: "b", project: "Argus", state: "done", action: "Bitti", prompt: "Takvimdeki boş günleri düzelt", reply: "Takvimde bölümü olmayan günler artık gri görünüyor; yeni sezon başlangıçları da işaretli.", updatedAt: Date.now() - 14 * 60_000, turnAt: Date.now() - 22 * 60_000, edits: 4, commands: 1, files: ["Calendar.tsx"] },
  ],
  asks: [{ askId: 7, session: "a", project: "Nook", tool: "Bash", title: "Komut çalıştırmak istiyor", detail: "npm run build", questions: null, canAlways: true, at: Date.now() - 20_000 }],
  plan: { fiveHour: { usedPct: 42, resetsAt: Date.now() + 2.5 * 3600_000 }, sevenDay: { usedPct: 68, resetsAt: Date.now() + 3 * 86400_000 }, updatedAt: Date.now() },
};

export const getClaude = (p: Pairing) =>
  import.meta.env.DEV && p.key === "demo"
    ? Promise.resolve(DEMO_CLAUDE)
    : request(p, "GET", "/v1/claude")
        .then((r) => r.json() as Promise<ClaudeInfo | null>)
        .then((c) => (cache("claude", c), c));

/** Oturuma telefondan istek: PC'de terminaline yazılır ve gönderilir */
export const claudeSend = (p: Pairing, session: string, text: string) =>
  import.meta.env.DEV && p.key === "demo" ? Promise.resolve() : request(p, "POST", "/v1/claude/send", { session, text }).then(() => undefined);

/** Onay isteğine cevap: izin ver, her zaman izin ver, reddet ya da sorulara cevaplar */
export const claudeDecide = (p: Pairing, askId: number, decision: "allow" | "always" | "deny" | { answers: Record<string, string | string[]> }) =>
  import.meta.env.DEV && p.key === "demo" ? Promise.resolve() : request(p, "POST", "/v1/claude/decide", { askId, decision }).then(() => undefined);

export async function phoneClipboard(): Promise<{ read: () => Promise<string>; write: (t: string) => Promise<void> }> {
  try {
    const m = await import("@tauri-apps/plugin-clipboard-manager");
    return { read: () => m.readText().then((t) => t ?? ""), write: (t) => m.writeText(t) };
  } catch {
    return { read: () => navigator.clipboard.readText(), write: (t) => navigator.clipboard.writeText(t) };
  }
}

// ---------------------------------------------------------------- Hum

export interface HumTrack {
  key: string;
  title: string;
  artist: string;
  album?: string | null;
  cover?: string | null;
  url?: string | null;
}

export type HumOutcome = { status: "found"; track: HumTrack } | { status: "none" } | { status: "silent" } | { status: "error"; message: string };

/** PC'deki Hum geçmişi (telefonun duydukları dahil) */
export interface PcHum {
  id: string;
  title: string;
  artist: string;
  cover: string | null;
  url: string | null;
  at: number;
  phone: boolean;
}

/** Mikrofondan 16 kHz mono ses (s16le): PC Shazam'a sorar, bulursa geçmişe (ve izlenen Argus içeriğine) yazar.
 *  agoMs: PC kapalıyken kaydedilip sonradan gönderilen dinleme ne kadar önceydi */
export const humRecognize = (p: Pairing, pcm: Int16Array, agoMs = 0) =>
  DEMO(p)
    ? new Promise<HumOutcome>((r) =>
        setTimeout(() => r({ status: "found", track: { key: "1", title: "Blinding Lights", artist: "The Weeknd", cover: null, url: null } }), 900),
      )
    : request(p, "POST", agoMs ? `/v1/hum?ago=${Math.round(agoMs)}` : "/v1/hum", new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 20_000).then(
        (r) => r.json() as Promise<HumOutcome>,
      );

export const getHums = (p: Pairing) =>
  DEMO(p)
    ? Promise.resolve<PcHum[]>([
        { id: "h1", title: "Blinding Lights", artist: "The Weeknd", cover: null, url: null, at: Date.now() - 120_000, phone: true },
        { id: "h2", title: "Kara Toprak", artist: "Barış Manço", cover: null, url: null, at: Date.now() - 3_600_000, phone: false },
        { id: "h3", title: "Where Is My Mind?", artist: "Pixies", cover: null, url: null, at: Date.now() - 86_400_000, phone: false },
      ])
    : request(p, "GET", "/v1/hum")
        .then((r) => r.json().then((j: { hums: PcHum[] | null }) => j.hums ?? []))
        .then((h) => (cache("hums", h), h));

/** Nook'un günlüğü: PC her gece yazar, en yeni önce */
export interface PcDiary {
  day: string;
  text: string;
  at: number;
}

export const getDiary = (p: Pairing) =>
  DEMO(p)
    ? Promise.resolve<PcDiary[]>([
        { day: today(), text: "Bugün Luko Figma'ya öyle bir daldı ki farenin pili %7'ye kadar düştü. Araya iki bölüm Mehmed sıkıştırdı, sonra dört saat VS Code'a gömüldü. İmleç tam 1,3 km yürüdü; ben olsam yorulurdum. Neyse ki beş bardak suyu unutmadı.", at: Date.now() - 600_000 },
        { day: "2026-10-16", text: "Sabah Spotify, öğlen Discord, akşam yine Figma: günü bir üçgen gibiydi. Ben de köşemde oturup su hatırlattım, iki kez dinledi.", at: Date.now() - 86_400_000 },
      ])
    : request(p, "GET", "/v1/diary")
        .then((r) => r.json().then((j: { diary: PcDiary[] | null }) => j.diary ?? []))
        .then((d) => (cache("diary", d), d));

/** PC'deki Nook'un yama notları (yalnızca metin; en yeni sürüm önce) */
export interface PcNote {
  version: string;
  date: string;
  headline: string;
  major?: boolean;
  items: { title: string; text: string }[];
}

export const getPatchNotes = (p: Pairing) =>
  DEMO(p)
    ? Promise.resolve<PcNote[]>([
        {
          version: "0.3.1",
          date: "23 Ekim 2026",
          headline: "Kısayollarda otomasyonlar, Studio'da oyun geçmişi ve Bugün'de bugünün günlüğü",
          items: [
            { title: "Otomasyonlar: bu olunca şunu yap", text: "Studio › Kısayollar'da yeni Otomasyonlar sekmesi. Bir şey olunca Nook senin yerine yapıyor." },
            { title: "Rutinlere yeni adımlar", text: "Tuşlara ve otomasyonlara ses seviyesi, parlaklık, “Nook söylesin”, bekle, Wi-Fi ve Bluetooth adımları geldi." },
          ],
        },
        { version: "0.3.0", date: "20 Ekim 2026", headline: "Yepyeni ada, Nook Studio ve kapalı ada kapsülleri", major: true, items: [{ title: "Nook Studio", text: "Bütün ayarlar tek pencerede." }] },
      ])
    : request(p, "GET", "/v1/patch-notes")
        .then((r) => r.json().then((j: { notes: PcNote[] | null }) => j.notes ?? []))
        .then((n) => (cache("patchNotes", n), n));

// ---------------------------------------------------------------- Kısayollar

/** PC'deki kısayol tuşu (adımları PC'de; telefon yalnızca basar) */
export interface PcKey {
  id: string;
  label: string;
  /** Masaüstündeki simge adı (DECK_ICONS) */
  icon: string;
  color: string;
  steps: number;
  /** Ana ekranda da gösterilsin */
  home: boolean;
  /** Kapatma/uyku: ikinci dokunuşta çalışır */
  danger: boolean;
  /** Uygulama tuşunun kendi simgesi (PNG data URL) */
  appIcon: string | null;
}

export interface PcAuto {
  id: string;
  label: string;
  on: boolean;
  /** "Her gün 23:00" gibi */
  when: string;
  icon: string;
  color: string;
  steps: number;
}

export interface PcDeck {
  keys: PcKey[];
  autos: PcAuto[];
}

const DEMO_DECK: PcDeck = {
  keys: [
    { id: "d-mic", label: "Mikrofon", icon: "mic", color: "#f2a33a", steps: 1, home: true, danger: false, appIcon: null },
    { id: "d-mute", label: "Ses", icon: "volume", color: "#f0545c", steps: 1, home: false, danger: false, appIcon: null },
    { id: "k3", label: "Oyun modu", icon: "scene", color: "#8f6bff", steps: 3, home: true, danger: false, appIcon: null },
    { id: "d-desktop", label: "Masaüstü", icon: "desktop", color: "#3d8bff", steps: 1, home: false, danger: false, appIcon: null },
    { id: "d-lock", label: "Kilitle", icon: "lock", color: "#3fbfa5", steps: 1, home: true, danger: false, appIcon: null },
    { id: "k6", label: "Spotify", icon: "app", color: "#3d8bff", steps: 1, home: false, danger: false, appIcon: null },
    { id: "k7", label: "Uyku", icon: "sleep", color: "#3d8bff", steps: 1, home: false, danger: true, appIcon: null },
  ],
  autos: [
    { id: "a1", label: "Gece modu", on: true, when: "Her gün 23:00", icon: "clock", color: "#ffd23f", steps: 4 },
    { id: "a2", label: "Oyun bitince mola", on: true, when: "Oyun bitince", icon: "play", color: "#f0545c", steps: 1 },
    { id: "a3", label: "Ayrılınca mikrofon kapansın", on: false, when: "Kilitlenince", icon: "lock", color: "#3fbfa5", steps: 1 },
  ],
};

export const getDeck = (p: Pairing) =>
  DEMO(p)
    ? Promise.resolve(DEMO_DECK)
    : request(p, "GET", "/v1/deck")
        .then((r) => r.json().then((j: { keys: PcKey[] | null; autos: PcAuto[] | null }) => ({ keys: j.keys ?? [], autos: j.autos ?? [] })))
        .then((d) => (cache("deck", d), d));

/** Tuşa PC'de bas */
export const runPcKey = (p: Pairing, id: string) => (DEMO(p) ? Promise.resolve() : request(p, "POST", "/v1/deck", { op: "run", id }).then(() => undefined));

/** Otomasyonu koşulsuz şimdi çalıştır */
export const runPcAuto = (p: Pairing, id: string) => (DEMO(p) ? Promise.resolve() : request(p, "POST", "/v1/deck", { op: "run-auto", id }).then(() => undefined));

/** Otomasyonu aç / kapa */
export const setPcAuto = (p: Pairing, id: string, on: boolean) => (DEMO(p) ? Promise.resolve() : request(p, "POST", "/v1/deck", { op: "auto", id, on }).then(() => undefined));

/** PC'ye 1 bardak su içildiğini bildir */
export const drinkWater = (p: Pairing) =>
  request(p, "POST", "/v1/water", { op: "drank", own: true }).then(() => undefined);

/** Su durumunu PC'den sorgula */
export const getWaterStatus = (p: Pairing) =>
  request(p, "GET", "/v1/water").then((r) => r.json() as Promise<{ due: boolean; nextAt: number | null; last: number; count?: number; goal?: number }>);
