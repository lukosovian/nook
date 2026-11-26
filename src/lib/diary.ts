/**
 * Nook'un günlüğü: gün boyu hangi uygulamada ne kadar kalındığı, imlecin ne kadar yol aldığı, kablosuz
 * farenin pili, Argus'ta izlenenler, müzik, su, odak… toplanır; gece (22:30'dan sonra) ya da ertesi günün
 * ilk açılışında Gemini (Claude seçiliyse Claude), Nook'un ağzından 3-4 cümlelik mizahi bir günlük yazar. Adada
 * kart, Studio ana sayfası, günün özeti ve Nook Mobil'de görünür. Pazar akşamı (ya da sonraki ilk açılışta)
 * aynı üslupla haftanın günlüğü de yazılır.
 */
import { useEffect } from "react";
import { foregroundApp, isPrimary, mouseTravel } from "./bridge";
import { generateOnce, pickQuickModel } from "./ai";
import { claudeAsk } from "./assist";
import { claudeOnce } from "./anthropic";
import { modelsFor } from "../hooks/useGemini";
import { useArgus } from "./argus";
import { nookName } from "./look";
import { note } from "./log";
import { dayKey, EMPTY_DAY, useNook } from "../store/nook";
import { lang, LANG_NAME_TR, tt } from "./i18n";

/** Bir fiziksel pikselin ekrandaki boyu (cm): 24-27 inçlik ekranların ortalaması */
const CM_PER_PX = 0.026;
/** Bundan az bilgisayar başında geçen günün günlüğü yazılmaz (dk) */
const MIN_ACTIVE = 20;
/** Bu saatten sonra o günün günlüğü yazılır */
const NIGHT = { h: 22, m: 30 };
const CHECK_EVERY_MS = 10 * 60_000;

/** Kendi pencerelerimiz ve sistem kabukları uygulama sayılmaz */
const SKIP_APPS = /^(nook|lockapp|searchhost|searchapp|shellexperiencehost|startmenuexperiencehost|applicationframehost|textinputhost|systemsettingsbroker|dwm|rundll32|consent)$/i;

/** Sık uygulamaların okunur adı (exe adından) */
const APP_NAMES: Record<string, string> = {
  chrome: "Chrome",
  msedge: "Edge",
  firefox: "Firefox",
  opera: "Opera",
  brave: "Brave",
  code: "VS Code",
  cursor: "Cursor",
  explorer: tt("Dosya Gezgini"),
  figma: "Figma",
  photoshop: "Photoshop",
  illustrator: "Illustrator",
  afterfx: "After Effects",
  "adobe premiere pro": "Premiere Pro",
  blender: "Blender",
  discord: "Discord",
  spotify: "Spotify",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  steam: "Steam",
  steamwebhelper: "Steam",
  winword: "Word",
  excel: "Excel",
  powerpnt: "PowerPoint",
  outlook: "Outlook",
  "ms-teams": "Teams",
  teams: "Teams",
  windowsterminal: tt("Terminal"),
  cmd: tt("Komut İstemi"),
  powershell: "PowerShell",
  notepad: tt("Not Defteri"),
  obs64: "OBS",
  vlc: "VLC",
  argus: "Argus",
  claude: "Claude",
  slack: "Slack",
  zoom: "Zoom",
  notion: "Notion",
};

export function appLabel(exe: string) {
  return APP_NAMES[exe.toLowerCase()] ?? exe.charAt(0).toUpperCase() + exe.slice(1);
}

let lastTravel: number | null = null;

/** Dakikada bir (Karne sayacıyla birlikte): öndeki uygulama, imlecin yolu, farenin pili */
export async function logDiaryMinute(away: boolean) {
  if (!isPrimary) return;
  const [exe, travel] = await Promise.all([away ? null : foregroundApp().catch(() => null), mouseTravel().catch(() => 0)]);
  const s = useNook.getState();
  const cm = lastTravel === null || travel < lastTravel ? 0 : Math.round((travel - lastTravel) * CM_PER_PX);
  lastTravel = travel;
  if (cm > 0) s.track({ mouse: cm });
  const app = exe && !SKIP_APPS.test(exe) ? appLabel(exe) : null;
  s.logMinute(app, s.devices?.mouse?.percent ?? null);
}

const hm = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} saat ${Math.round(min % 60)} dakika` : `${Math.round(min)} dakika`);

/** O günün verisi, Gemini'ye giden düz yazı */
function facts(day: string): string | null {
  const s = useNook.getState();
  const d = { ...EMPTY_DAY, ...s.days[day] };
  if (d.active < MIN_ACTIVE) return null;
  const log = s.dayLog[day];
  const lines = [`Bilgisayar başında: ${hm(d.active)}.`];
  const apps = Object.entries(log?.apps ?? {})
    .sort((a, b) => b[1] - a[1])
    .filter(([, m]) => m >= 3)
    .slice(0, 5);
  if (apps.length) lines.push(`En çok kullanılan uygulamalar: ${apps.map(([a, m]) => `${a} (${hm(m)})`).join(", ")}.`);
  if (d.music) lines.push(`Müzik dinleme: ${hm(d.music)}.`);
  if (d.game) lines.push(`Oyun: ${hm(d.game)}.`);
  if (d.focus) lines.push(`Odak sayacıyla çalışma: ${hm(d.focus)}${d.pomodoros ? `, ${d.pomodoros} pomodoro` : ""}.`);
  lines.push(s.settings.waterEvery > 0 || d.water ? `İçilen su: ${d.water} bardak.` : "");
  if (d.care) lines.push(`Nook'la ilgilenme (sevme, oyun, sohbet): ${d.care} kez.`);
  if (d.notifs) lines.push(`Gelen bildirim: ${d.notifs}.`);
  if (d.mouse > 100) lines.push(`İmlecin ekranda aldığı yol: yaklaşık ${d.mouse >= 10_000 ? `${(d.mouse / 100_000).toFixed(1)} km` : `${Math.round(d.mouse / 100)} metre`}.`);
  if (log?.mouseBattery !== undefined && log.mouseBattery < 100) lines.push(`Kablosuz farenin pili gün içinde en düşük %${log.mouseBattery}'e indi.`);
  const snap = useArgus.getState().snap;
  if (snap) {
    const eps = snap.episodeDays[day] ?? 0;
    const titles = snap.items.filter((i) => i.watchDates.includes(day)).map((i) => i.title);
    if (eps || titles.length) lines.push(`Argus'ta izlenenler: ${titles.slice(0, 4).join(", ") || "-"}${eps ? ` (${eps} bölüm)` : ""}.`);
  }
  if (d.moodN) lines.push(`Nook'un gün boyu keyfi: ortalama %${Math.round(d.moodSum / d.moodN)}.`);
  return lines.filter(Boolean).join("\n");
}

let writing = false;

/** Günlük yazabilecek bir zekâ var mı: Claude seçili ve anahtarlıysa Claude, değilse Gemini anahtarı */
export const diaryKey = (s = useNook.getState().settings) => (s.aiProvider === "claude" && s.claudeKey.trim()) || s.geminiKey.trim();

/** Seçili zekâyla tek seferlik yazı: Claude (seçiliyse), değilse Gemini'nin hızlı ve sohbet modeli */
async function compose(prompt: string, system: string, what: string): Promise<string | null> {
  const clean = (t: string) => t.trim().replace(/^["“]|["”]$/g, "");
  const claude = claudeAsk();
  if (claude) {
    try {
      return clean(await claudeOnce(claude.key, claude.model, prompt, system)) || null;
    } catch (e) {
      note(`${what} claude: ${(e as Error).message}`);
      return null;
    }
  }
  const s = useNook.getState();
  const key = s.settings.geminiKey.trim();
  if (!key) return null;
  const quick = pickQuickModel(await modelsFor(key).catch(() => []));
  const models = [...new Set([quick, s.settings.aiModel].filter(Boolean) as string[])];
  for (const model of models) {
    try {
      const text = clean(await generateOnce(key, model, [{ text: prompt }], system));
      if (text) return text;
    } catch (e) {
      note(`${what} ${model}: ${(e as Error).message}`);
    }
  }
  return null;
}

/** O günün günlüğünü yazar (yapay zekâ anahtarı ve yeterli veri yoksa null) */
export async function writeDiary(day: string): Promise<string | null> {
  const s = useNook.getState();
  const data = facts(day);
  if (!diaryKey() || !data || writing) return null;
  writing = true;
  try {
    const name = nookName();
    const user = s.settings.userName.trim();
    const when = day === dayKey() ? "bugün" : "dün";
    const system = [
      `Sen ${name}'sun: kullanıcının Windows bilgisayarında, ekranın üst kenarında yaşayan sevimli, şakacı bir maskot.`,
      `Kendi ağzından, ${LANG_NAME_TR[lang]} dilinde, ${when} için 3-4 cümlelik kısa, sıcak ve mizahi bir günlük yazıyorsun.`,
      user ? `Kullanıcıdan adıyla (${user}) ve üçüncü şahıs olarak bahset.` : "Kullanıcıdan 'benimki' ya da 'insanım' diye üçüncü şahıs olarak bahset.",
      "Yalnızca verilen verilere dayan, olmayan bir şey uydurma; birkaç ilginç ayrıntıyı seç, hepsini sayma. Sayıları doğal yuvarla.",
      "Hafif takılabilirsin ama kırıcı olma; iyi bir şey yaptıysa (su içtiyse, odaklandıysa) takdir et. Başlık, tarih, emoji ya da tırnak ekleme; düz paragraf yaz.",
      `Örnek ton: "Bugün Luko saatlerce tasarım yaptı, farenin pilini %7'ye kadar sömürdü, araya bir bölüm Mehmed sıkıştırdı; neyse ki suyu unutmadı."`,
    ].join(" ");
    const text = await compose(`${when === "bugün" ? "Bugünün" : "Dünün"} verileri:\n${data}`, system, "günlük");
    if (!text) return null;
    useNook.getState().setDiary(day, text);
    note(`günlük yazıldı: ${day}, ${text.length} karakter`);
    return text;
  } finally {
    writing = false;
  }
}

/** Pazar bu saatten sonra haftanın günlüğü yazılır */
const WEEK_EVENING = 20;

/** Haftanın anahtarı: o haftanın pazartesi günü ("2026-11-23") */
export function weekKey(d = new Date()) {
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)));
}

/** Haftanın yedi günü (pazartesi … pazar) */
const weekDays = (week: string) => {
  const [y, m, d] = week.split("-").map(Number);
  return Array.from({ length: 7 }, (_, i) => new Date(y, m - 1, d + i));
};

/** Haftanın verisi: günlerin toplamı, en dolu gün, o haftanın günlükleri (en az iki gün bilgisayar başında geçtiyse) */
function weekFacts(week: string): string | null {
  const s = useNook.getState();
  const days = weekDays(week).map((date) => ({ date, key: dayKey(date), d: { ...EMPTY_DAY, ...s.days[dayKey(date)] } }));
  if (days.filter((x) => x.d.active >= MIN_ACTIVE).length < 2) return null;
  const sum = (f: "active" | "music" | "game" | "focus" | "pomodoros" | "water" | "notifs" | "care") => days.reduce((a, x) => a + x.d[f], 0);
  const name = (date: Date) => date.toLocaleDateString("tr-TR", { weekday: "long" });
  const busiest = [...days].sort((a, b) => b.d.active - a.d.active)[0];
  const lines = [`Bu hafta bilgisayar başında toplam: ${hm(sum("active"))}; en uzun gün ${name(busiest.date)} (${hm(busiest.d.active)}).`];
  if (sum("music")) lines.push(`Müzik dinleme: ${hm(sum("music"))}.`);
  if (sum("game")) lines.push(`Oyun: ${hm(sum("game"))}.`);
  if (sum("focus")) lines.push(`Odak sayacıyla çalışma: ${hm(sum("focus"))}${sum("pomodoros") ? `, ${sum("pomodoros")} pomodoro` : ""}.`);
  if (s.settings.waterEvery > 0 || sum("water")) lines.push(`İçilen su: ${sum("water")} bardak.`);
  if (sum("care")) lines.push(`Nook'la ilgilenme: ${sum("care")} kez.`);
  if (sum("notifs")) lines.push(`Gelen bildirim: ${sum("notifs")}.`);
  const snap = useArgus.getState().snap;
  if (snap) {
    const eps = days.reduce((a, x) => a + (snap.episodeDays[x.key] ?? 0), 0);
    const titles = [...new Set(snap.items.filter((i) => days.some((x) => i.watchDates.includes(x.key))).map((i) => i.title))];
    if (eps || titles.length) lines.push(`Argus'ta izlenenler: ${titles.slice(0, 6).join(", ") || "-"}${eps ? ` (${eps} bölüm)` : ""}.`);
  }
  const notes = days.filter((x) => s.diary[x.key]).map((x) => `${name(x.date)}: ${s.diary[x.key].text}`);
  if (notes.length) lines.push("", "Bu haftanın günlükleri:", ...notes);
  return lines.join("\n");
}

let writingWeek = false;

/** Haftanın günlüğünü yazar (yapay zekâ anahtarı ve yeterli veri yoksa null) */
export async function writeWeekDiary(week: string): Promise<string | null> {
  const s = useNook.getState();
  const data = weekFacts(week);
  if (!diaryKey() || !data || writingWeek) return null;
  writingWeek = true;
  try {
    const user = s.settings.userName.trim();
    const system = [
      `Sen ${nookName()}'sun: kullanıcının Windows bilgisayarında, ekranın üst kenarında yaşayan sevimli, şakacı bir maskot.`,
      `Kendi ağzından, ${LANG_NAME_TR[lang]} dilinde, geçen haftayı anlatan 4-5 cümlelik kısa, sıcak ve mizahi bir haftalık günlük yazıyorsun.`,
      user ? `Kullanıcıdan adıyla (${user}) ve üçüncü şahıs olarak bahset.` : "Kullanıcıdan 'benimki' ya da 'insanım' diye üçüncü şahıs olarak bahset.",
      "Yalnızca verilen verilere dayan, olmayan bir şey uydurma; haftanın öne çıkanlarını seç, günleri tek tek sayma. Sayıları doğal yuvarla.",
      "Hafif takılabilirsin ama kırıcı olma; iyi giden şeyleri takdir et, sona gelecek hafta için tek cümlelik tatlı bir dilek ekle. Başlık, tarih, emoji ya da tırnak ekleme; düz paragraf yaz.",
    ].join(" ");
    const text = await compose(`Haftanın verileri:\n${data}`, system, "haftalık günlük");
    if (!text) return null;
    useNook.getState().setWeekDiary(week, text);
    note(`haftalık günlük yazıldı: ${week}, ${text.length} karakter`);
    return text;
  } finally {
    writingWeek = false;
  }
}

const yesterdayKey = () => {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return dayKey(d);
};

/** Gece bugünün, sabah ilk açılışta (yazılmadıysa) dünün günlüğü; yalnızca ana adada */
export function useDiary() {
  useEffect(() => {
    if (!isPrimary) return;
    // Yazılamadıysa (kota doldu, bağlantı yok) bir saat sonra yeniden denenir
    let retryAt = 0;
    const check = async () => {
      const s = useNook.getState();
      if (!diaryKey(s.settings) || Date.now() < retryAt) return;
      const now = new Date();
      // Haftalık: pazar 20:00'den sonra bu hafta, değilse (yazılmadıysa) geçen hafta
      if (s.settings.weeklyDiary) {
        const week = now.getDay() === 0 && now.getHours() >= WEEK_EVENING ? weekKey(now) : weekKey(new Date(now.getTime() - 7 * 86_400_000));
        if (!s.weekDiary[week] && weekFacts(week)) {
          if (await writeWeekDiary(week)) useNook.getState().pushToast({ kind: "chat", title: tt("Haftanın günlüğünü yazdım"), detail: tt("Studio ana sayfasında oku"), ms: 8000 });
          else retryAt = Date.now() + 60 * 60_000;
          return;
        }
      }
      if (!s.settings.diary) return;
      const today = dayKey();
      const y = yesterdayKey();
      if (!s.diary[y] && now.getHours() >= 5 && facts(y)) {
        if (await writeDiary(y)) useNook.getState().pushToast({ kind: "chat", title: tt("Dünkü günlüğümü yazdım"), detail: tt("Studio ana sayfasında ya da telefonda oku"), ms: 8000 });
        else retryAt = Date.now() + 60 * 60_000;
        return;
      }
      const night = now.getHours() > NIGHT.h || (now.getHours() === NIGHT.h && now.getMinutes() >= NIGHT.m);
      if (night && !s.diary[today]) {
        const text = await writeDiary(today);
        if (text) useNook.getState().pushToast({ kind: "chat", title: tt("Bugünü günlüğüme yazdım"), detail: tt("Studio ana sayfasında ya da telefonda oku"), ms: 8000 });
        else retryAt = Date.now() + 60 * 60_000;
      }
    };
    // Açılışta dünkü günlük eksikse erkenden yazılsın (Studio ve telefon)
    const first = window.setTimeout(() => void check(), 8_000);
    const every = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);
}

/** Gösterilecek en yeni günlük: bugünün ya da dünün */
export function latestDiary(diary: Record<string, { text: string; at: number }>) {
  const day = Object.keys(diary).sort().at(-1);
  return day ? { day, ...diary[day] } : null;
}
