import { brightnessSet, quickAction, quickSet, quickVolume, shieldOn, type AppEntry } from "./bridge";
import { setPowerTimer } from "./powerTimer";
import type { ArgusItem } from "./argus";
import { evaluate, formatNumber } from "./calc";
import { convert } from "./convert";
import { ek, nookName } from "./look";
import { searchEmoji } from "./emoji";
import { convertCurrency, parseCurrency, translate } from "./online";
import { tt } from "./i18n";
import { useNook } from "../store/nook";
import { parseAction, type ActionCmd } from "./actionCmd";

const hasKey = () => {
  const s = useNook.getState().settings;
  return !!(s.aiProvider === "claude" ? s.claudeKey : s.geminiKey).trim();
};

export type ResultKind = "calc" | "convert" | "currency" | "translate" | "emoji" | "app" | "web" | "note" | "ask" | "argus" | "timer" | "action";

export interface SearchResult {
  id: string;
  kind: ResultKind;
  title: string;
  subtitle: string;
  /** calc/convert: panoya kopyalanacak; app: kısayol yolu; web: URL; note: not metni */
  payload: string;
}

/** Basit bulanık eşleşme puanı: baştan eşleşme > kelime başı > içerir > harf sırası. */
/** Küçük harfe çevirir; ı/I/İ tek "i" sayılır ("Illustrator", "GIMP" Türkçe küçültmede kaybolmasın) */
export const fold = (s: string) => s.toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/i̇/g, "i");

function score(name: string, q: string): number {
  const n = fold(name);
  if (n.startsWith(q)) return 100 - n.length / 10;
  if (n.split(/[\s\-_.]+/).some((w) => w.startsWith(q))) return 80 - n.length / 10;
  if (n.includes(q)) return 60 - n.length / 10;
  let i = 0;
  for (const ch of n) if (ch === q[i]) i++;
  return i === q.length ? 30 - n.length / 10 : -1;
}

const MAX_APPS = 5;

const MAX_ARGUS = 3;

export function search(query: string, apps: AppEntry[], argus: ArgusItem[] = []): SearchResult[] {
  const q = query.trim();
  if (!q) return [];
  const out: SearchResult[] = [];

  // "wifi kapat", "ses 30", "kilitle"… → eylem komutu (Enter ile uygulanır)
  const act = useNook.getState().settings.searchActions ? parseAction(q) : null;
  if (act) out.push({ id: "action", kind: "action", title: actionTitle(act), subtitle: tt("Enter ile uygula"), payload: JSON.stringify(act) });

  // "/adres" → Pano › Parçacıklar'daki hazır metin; Enter ile kopyalanır ("convert" türü: yükü kopyalar)
  if (q.startsWith("/"))
    for (const sn of useNook.getState().snippets ?? [])
      if (sn.trigger && fold(sn.trigger).startsWith(fold(q))) out.push({ id: `snippet:${sn.id}`, kind: "convert", title: tt("Parçacık: {0}", sn.name), subtitle: tt("Enter ile kopyala"), payload: sn.text });

  // "not: …" → uçucu nota ekle
  const note = /^not[:\s]\s*(.+)$/i.exec(q);
  if (note) {
    out.push({ id: "note", kind: "note", title: note[1], subtitle: tt("Nota ekle"), payload: note[1] });
  }

  // "çay 3 dk", "3 dk" → hızlı zamanlayıcı (yalnızca sonu sayı + süre birimiyle biten sorguda)
  const timer = note ? null : /^(?:(.+?)\s+)?(\d{1,3})\s*(dk|dakika|sn|saniye|sa|saat|min|m|h|s)$/i.exec(q);
  if (timer && Number(timer[2]) > 0) {
    const n = Number(timer[2]);
    const unit = fold(timer[3]);
    const [ms, text] = /^(sn|saniye|s)$/.test(unit) ? [n * 1000, tt("{0} sn", n)] : /^(sa|saat|h)$/.test(unit) ? [n * 3600_000, tt("{0} sa", n)] : [n * 60_000, tt("{0} dk", n)];
    const label = timer[1]?.trim() ?? "";
    out.push({ id: "timer", kind: "timer", title: tt("Zamanlayıcı: {0}", label ? `${label} · ${text}` : text), subtitle: tt("Enter ile kur"), payload: JSON.stringify({ ms, label: label || tt("{0} sonra", text) }) });
  }

  // "emoji kalp" / ":kalp" → emojiler
  const emojis = searchEmoji(q);
  if (emojis.length) {
    emojis.forEach((e, i) => out.push({ id: `emoji:${i}`, kind: "emoji", title: e, subtitle: tt("Enter ile kopyala"), payload: e }));
    return out;
  }

  const conv = convert(q);
  if (conv) out.push({ id: "convert", kind: "convert", title: conv.text, subtitle: tt("Enter ile sonucu kopyala"), payload: conv.value });

  const calc = conv || parseCurrency(q) ? null : evaluate(q.replace(/=\s*$/, ""));
  if (calc !== null) {
    const v = formatNumber(calc);
    out.push({ id: "calc", kind: "calc", title: `= ${v}`, subtitle: tt("Enter ile sonucu kopyala"), payload: v });
  }

  const lower = fold(q);
  apps
    .map((a) => ({ a, s: score(a.name, lower) }))
    .filter((x) => x.s >= 0)
    .sort((x, y) => y.s - x.s)
    .slice(0, MAX_APPS)
    .forEach(({ a }) => out.push({ id: `app:${a.path}`, kind: "app", title: a.name, subtitle: tt("Uygulamayı aç"), payload: a.path }));

  // Argus arşivi (dizi/film)
  if (lower.length >= 2) {
    argus
      .map((it) => ({ it, s: Math.max(score(it.title, lower), it.original ? score(it.original, lower) - 1 : -1) }))
      .filter((x) => x.s >= 60)
      .sort((x, y) => y.s - x.s)
      .slice(0, MAX_ARGUS)
      .forEach(({ it }) =>
        out.push({
          id: `argus:${it.id}`,
          kind: "argus",
          title: it.title,
          subtitle: [it.status, it.kind, it.release?.slice(0, 4)].filter(Boolean).join(" · ") || "Argus",
          payload: it.id,
        }),
      );
  }

  // Yerel yapay zekâya sor
  out.push({ id: "ask", kind: "ask", title: q, subtitle: hasKey() ? tt("{0} sor", ek(nookName(), "a")) : tt("{0} sor · önce anahtar lazım", ek(nookName(), "a")), payload: q });

  const isUrl = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(q) && !/\s/.test(q);
  out.push(
    isUrl
      ? { id: "url", kind: "web", title: q, subtitle: tt("Tarayıcıda aç"), payload: q.startsWith("http") ? q : `https://${q}` }
      : {
          id: "web",
          kind: "web",
          title: q,
          subtitle: tt("Google'da ara"),
          payload: `https://www.google.com/search?q=${encodeURIComponent(q)}`,
        },
  );
  return out;
}

/** "action" sonucunu uygular (Wi-Fi, ses, parlaklık, kalkan, kilit, zamanlı kapatma) */
export async function runAction(payload: string) {
  const a = JSON.parse(payload) as ActionCmd;
  const done = () => {};
  if (a.do === "quick") await quickSet(a.key, a.on).catch(done);
  else if (a.do === "volume") await quickVolume(a.value / 100).catch(done);
  else if (a.do === "brightness") await brightnessSet(a.value).catch(done);
  else if (a.do === "shield") await shieldOn(false).catch(done);
  else if (a.do === "lock") await quickAction("lock").catch(done);
  else if (a.do === "shutdown") await setPowerTimer(Date.now() + a.min * 60_000).catch(done);
  else await setPowerTimer(null).catch(done);
}

/** "timer" sonucunu çalıştırır: o kadar süre sonra çalan tek seferlik alarm ("+5 dk" gibi) */
export function startTimer(payload: string) {
  const { ms, label } = JSON.parse(payload) as { ms: number; label: string };
  const st = useNook.getState();
  const at = Date.now() + ms;
  const d = new Date(at);
  st.addAlarm({ hour: d.getHours(), minute: d.getMinutes(), label, repeat: "once", oneShot: true, at, silent: st.settings.alarmSound === 0 });
}

/** İnternet gerektiren sonuçlar (döviz, çeviri) — yazmayı bitirince ayrıca eklenir. */
export async function searchOnline(query: string): Promise<SearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  const [cur, tr] = await Promise.all([convertCurrency(q).catch(() => null), translate(q).catch(() => null)]);
  const out: SearchResult[] = [];
  if (cur) out.push({ id: "currency", kind: "currency", title: cur.text, subtitle: tt("Güncel kur · Enter ile kopyala"), payload: cur.value });
  if (tr) out.push({ id: "translate", kind: "translate", title: tr.text, subtitle: tt("{0} · Enter ile kopyala", tr.pair), payload: tr.text });
  return out;
}

/** Eylem komutunun satır başlığı: "Wi-Fi kapat", "Ses %30", "30 dk sonra kapat" */
export function actionTitle(a: ActionCmd): string {
  switch (a.do) {
    case "volume":
      return tt("Ses %{0}", a.value);
    case "brightness":
      return tt("Parlaklık %{0}", a.value);
    case "shield":
      return tt("Gizlilik kalkanını aç");
    case "lock":
      return tt("Bilgisayarı kilitle");
    case "shutdown":
      return tt("{0} dk sonra kapat", a.min);
    case "cancelShutdown":
      return tt("Zamanlı kapatmayı iptal et");
    case "quick":
      switch (a.key) {
        case "wifi":
          return a.on ? tt("Wi-Fi aç") : tt("Wi-Fi kapat");
        case "bluetooth":
          return a.on ? tt("Bluetooth aç") : tt("Bluetooth kapat");
        case "dark":
          return a.on ? tt("Karanlık mod") : tt("Aydınlık mod");
        case "mute":
          return a.on ? tt("Sesi kapat") : tt("Sesi aç");
        case "mic":
          return a.on ? tt("Mikrofonu sustur") : tt("Mikrofonu aç");
      }
  }
}
