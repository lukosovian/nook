/**
 * Hızlı aramadaki eylem komutları: "wifi kapat", "bluetooth aç", "mikrofonu sustur", "parlaklık 40", "ses 30",
 * "karanlık mod", "kalkan", "kilitle", "30 dk sonra kapat", "kapatmayı iptal et" (İngilizceleri de: "wifi off",
 * "mute mic", "brightness 40", "lock", "shutdown in 30 min"). Saf işlev (içe aktarma yok): tek başına denenebilir.
 */

export type ActionCmd =
  | { do: "quick"; key: "wifi" | "bluetooth" | "dark" | "mute" | "mic"; on: boolean }
  | { do: "volume"; value: number }
  | { do: "brightness"; value: number }
  | { do: "shield" }
  | { do: "lock" }
  | { do: "shutdown"; min: number }
  | { do: "cancelShutdown" };

/** Küçük harf; ı/İ "i", kesme işaretleri ve "wi-fi" tiresi atılır */
const norm = (s: string) =>
  s
    .toLocaleLowerCase("tr")
    .replace(/ı/g, "i")
    .replace(/i̇/g, "i")
    .replace(/[’'`]/g, "")
    .replace(/wi-?fi/g, "wifi")
    .replace(/\s+/g, " ")
    .trim();

const ON = /^(aç|ac|acik|açık|on|enable|unmute|baslat|başlat)$/;
const OFF = /^(kapat|kapa|kapali|kapalı|off|disable|sustur|mute|sessize)$/;
/** Komut sözcükleri dışında kalabilecek dolgu: "turn", "al", "mod", "modu", "lütfen" */
const FILLER = /^(turn|al|mod|modu|mode|lutfen|lütfen|please|the|ekrani|ekranı|screen|pc|bilgisayari|bilgisayarı|computer)$/;

/** "%40", "40", "40%" → 0-100; değilse null */
const percent = (s: string) => {
  const m = /^%?(\d{1,3})%?$/.exec(s);
  return m && Number(m[1]) <= 100 ? Number(m[1]) : null;
};

/** Sorgu bir eylem komutu mu; değilse null */
export function parseAction(raw: string): ActionCmd | null {
  const q = norm(raw);
  if (!q || q.length > 40) return null;

  // Zamanlı kapatma: "30 dk sonra kapat", "1 saat sonra kapat", "shutdown in 30 min"
  const unit = "(dk|dak|dakika|min|mins|minute|minutes|m|sa|saat|h|hr|hour|hours)";
  let m = new RegExp(`^(\\d{1,3}(?:[.,]5)?)\\s*${unit}\\s*(?:sonra\\s+)?(?:kapat|kapan|bilgisayari kapat|shut ?down|turn off)$`).exec(q);
  m ??= new RegExp(`^(?:shut ?down|turn off|kapat)\\s+(?:in\\s+)?(\\d{1,3}(?:[.,]5)?)\\s*${unit}(?:\\s+(?:sonra|later))?$`).exec(q);
  if (m) {
    const n = Number(m[1].replace(",", "."));
    const min = Math.round(/^(sa|saat|h|hr|hour|hours)$/.test(m[2]) ? n * 60 : n);
    return min > 0 && min <= 24 * 60 ? { do: "shutdown", min } : null;
  }
  if (/^(kapatmayi iptal( et)?|kapatma iptal|zamanli kapatmayi iptal( et)?|iptal et kapatmayi|cancel (the )?shutdown|abort shutdown|shutdown cancel)$/.test(q)) return { do: "cancelShutdown" };

  if (/^((ekrani|bilgisayari) )?kilitle$|^lock( (the )?(screen|pc|computer))?$/.test(q)) return { do: "lock" };
  if (/^((gizlilik )?kalkan(i)?( ac| aç)?|(privacy )?shield( on)?)$/.test(q)) return { do: "shield" };

  // Sayılı: "parlaklık 40", "ses %30", "volume 30", "brightness 40%"
  const words = q.split(" ");
  if (words.length === 2 || words.length === 3) {
    const [head, ...rest] = words;
    const v = percent(rest.join("").replace(/^(yap|to)/, "")) ?? percent(rest[0]);
    if (v !== null) {
      if (/^(parlaklik|parlaklık|parlakligi|parlaklığı|brightness)$/.test(head)) return { do: "brightness", value: v };
      if (/^(ses|sesi|volume|vol)$/.test(head)) return { do: "volume", value: v };
    }
  }

  // Aç/kapat: nesne + fiil, sıra fark etmez ("wifi kapat", "turn off wifi", "mikrofonu sustur", "mute mic")
  if (words.length > 4) return null;
  let key: "wifi" | "bluetooth" | "dark" | "light" | "mute" | "mic" | null = null;
  let on: boolean | null = null;
  for (const w of words) {
    if (ON.test(w)) on = true;
    else if (OFF.test(w)) on = false;
    else if (/^wifi/.test(w)) key = "wifi";
    else if (/^(bluetooth|bt)/.test(w)) key = "bluetooth";
    else if (/^(mikrofon|mic|microphone)/.test(w)) key = "mic";
    else if (/^(karanlik|karanlık|dark)/.test(w)) key = "dark";
    else if (/^(aydinlik|aydınlık|light)/.test(w)) key = "light";
    else if (/^(ses|sound|audio|volume)$|^(sesi|sesini)$/.test(w)) key = "mute";
    else if (!FILLER.test(w)) return null;
  }
  // "mute" tek başına: sesi kapat; "unmute": aç
  if (!key && words.length === 1 && (q === "mute" || q === "unmute")) return { do: "quick", key: "mute", on: q === "mute" };
  if (!key) return null;
  // Karanlık / aydınlık mod: fiilsiz de olur ("karanlık mod")
  if (key === "dark" || key === "light") {
    const dark = key === "dark" ? on !== false : on === false;
    return { do: "quick", key: "dark", on: dark };
  }
  if (on === null) return null;
  // Mikrofon ve ses: "kapat/sustur" = sessize al (on: true)
  if (key === "mic" || key === "mute") return { do: "quick", key, on: !on };
  return { do: "quick", key, on };
}
