/**
 * Rust ⇄ React köprüsü. Tüm Tauri çağrıları buradan geçer.
 * Tauri dışında (`npm run dev` ile düz tarayıcı) Rust tarafını taklit eder;
 * böylece tasarım üzerinde tarayıcıda da hızlıca çalışabilirsin.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import * as autostart from "@tauri-apps/plugin-autostart";
import { tt } from "./i18n";

export const inTauri = isTauri();

/** "island" = ana ada; "island-1"… = "Tüm ekranlar" modundaki ek adalar. */
export const windowLabel = inTauri ? getCurrentWebviewWindow().label : "island";
/**
 * Kalıcı durumu değiştiren beslemeler (pano, ekran görüntüsü) yalnızca ana adada çalışır;
 * diğer adalar localStorage üzerinden eşitlenir.
 */
export const isPrimary = windowLabel === "island";

export const EVENTS = {
  cursor: "nook://cursor",
  idle: "nook://idle",
  clipboard: "nook://clipboard",
  media: "nook://media",
  stats: "nook://stats",
  event: "nook://event",
  screenshot: "nook://screenshot",
  volume: "nook://volume",
  brightness: "nook://brightness",
  level: "nook://level",
  search: "nook://search",
  relocate: "nook://relocate",
  devices: "nook://devices",
  fullscreen: "nook://fullscreen",
  privacy: "nook://privacy",
  downloads: "nook://downloads",
  downloadDone: "nook://download-done",
  notification: "nook://notification",
  notificationRemoved: "nook://notification-removed",
  voice: "nook://voice",
  wakeHeard: "nook://wake-heard",
  sttProgress: "nook://stt-progress",
  sttReady: "nook://stt-ready",
  voiceLevel: "nook://voice-level",
  askScreen: "nook://ask-screen",
  online: "nook://online",
  game: "nook://game",
  islandPos: "nook://island-pos",
  gameStart: "nook://game-start",
  gameBreak: "nook://game-break",
  foreground: "nook://foreground",
  lowWork: "nook://low-work",
  perchMove: "nook://perch-move",
  perchHop: "nook://perch-hop",
  perchLeave: "nook://perch-leave",
  clipboardImage: "nook://clipboard-image",
  clipboardFiles: "nook://clipboard-files",
  locked: "nook://locked",
  shelfShake: "nook://shelf-shake",
  shelfAdd: "nook://shelf-add",
  shelfPhone: "nook://shelf-phone",
  share: "nook://share",
  shareToggle: "nook://share-toggle",
  claude: "nook://claude",
  claudeResolved: "nook://claude-resolved",
  claudePlan: "nook://claude-plan",
  humToggle: "nook://hum-toggle",
  humLevel: "nook://hum-level",
  humFound: "nook://hum-found",
  tray: "nook://tray",
  studioGo: "nook://studio-go",
  /** Kısayol tuşunun klavye kısayoluna basıldı (tuşun kimliği) */
  deckKey: "nook://deck-key",
  /** Başka bir programın tuttuğu (Nook'un kaydedemediği) kısayollar */
  shortcutFailed: "nook://shortcut-failed",
  /** Nook Mobil: telefon eve geldi / şarja takıldı / çıkarıldı */
  phoneEvent: "nook://phone-event",
  /** Nook Mobil: adadan yazılan bildirim cevabı telefonda gönderildi mi */
  phoneReplyResult: "nook://phone-reply-result",
  /** WhatsApp Web köprüsü durum ve mesaj güncellemesi */
  whatsapp: "nook://whatsapp",
  /** Parçacık seçici kısayoluna basıldı */
  snippets: "nook://snippets",
  /** Ekrandan yazı kopyala bitti: okunan metin (boş = yazı bulunamadı) */
  ocr: "nook://ocr",
  /** Telefon köprüsü açıldı / kapandı (boolean) */
  remoteEnabled: "nook://remote-enabled",
} as const;

/** Panoya kopyalanan metin ve kopyalayan uygulama (küçük harf, .exe'siz; bilinmiyorsa boş) */
export interface ClipPayload {
  text: string;
  app: string;
}
export interface ClipImagePayload {
  path: string;
  width: number;
  height: number;
  app: string;
}
export interface ClipFilesPayload {
  paths: string[];
  app: string;
}

/** Windows bildirim merkezine düşen bir bildirim (Discord, WhatsApp, Mail…). */
export interface NotificationPayload {
  id: number;
  app: string;
  appId: string;
  title: string;
  body: string;
  /** Uygulama ikonu (PNG data URL) */
  icon: string | null;
  /** Telefondan geldi (Nook Mobil) */
  phone?: boolean;
  /** Telefondaki bildirime RemoteInput ile yanıt göndermek için anahtar ("pkg|title") */
  replyKey?: string | null;
  /** PC kapalıyken telefonda bekleyip sonradan geldi: adada kart açılmaz */
  quiet?: boolean;
  /** Telefondaki bildirimin anahtarı: telefonda kalkınca (görüldü) burada da kalkar */
  phoneKey?: string | null;
  /** Telefonda çalan arama: kartta Reddet / Sessize al */
  call?: PhoneCall | null;
}

export interface PhoneCall {
  canDecline: boolean;
  canMute: boolean;
}

/** Telefonda çalan aramayı reddet ya da zilini kıs */
export const phoneCallAction = (key: string, action: "decline" | "mute") =>
  inTauri ? invoke<void>("phone_call_action", { key, action }) : Promise.resolve();

export interface WaChat {
  id: string;
  title: string;
  lastText: string;
  time: string;
  unread: number;
  avatar?: string | null;
}

export interface WaMessage {
  id: string;
  sender: string;
  text: string;
  time: string;
  fromMe: boolean;
}

export interface WaState {
  status: "disconnected" | "loading" | "qr" | "ready";
  qr: string | null;
  chats: WaChat[];
  activeChat: string | null;
  messages: WaMessage[];
  windowVisible: boolean;
  enabled: boolean;
}

const WA_DEMO: WaState = {
  status: "ready",
  qr: null,
  chats: [
    { id: "Elif", title: "Elif", lastText: "Akşam 8'de buluşuyoruz değil mi?", time: "21:14", unread: 2 },
    { id: "Mert", title: "Mert", lastText: "Dosyaları rafa bıraktım, bakarsın", time: "20:42", unread: 0 },
    { id: "Tasarım Ekibi", title: "Tasarım Ekibi", lastText: "Yeni sürüm harika olmuş!", time: "19:05", unread: 1 },
  ],
  activeChat: "Elif",
  messages: [
    { id: "m1", sender: "Elif", text: "Selam! Nook'un yeni sürümünü denedin mi?", time: "21:12", fromMe: false },
    { id: "m2", sender: "Sen", text: "Evet, şu an adadan yazıyorum 😄", time: "21:13", fromMe: true },
    { id: "m3", sender: "Elif", text: "Akşam 8'de buluşuyoruz değil mi?", time: "21:14", fromMe: false },
  ],
  windowVisible: false,
  enabled: true,
};

export const replyNotification = (replyKey: string, text: string) =>
  inTauri ? invoke<void>("reply_notification", { replyKey, text }) : Promise.resolve();
/** Sistem paneli açık: Rust istatistikleri saniyede bir (kimse bakmıyorken 10 sn'de bir) yollar */
export const statsWatch = (on: boolean) => (inTauri ? invoke<void>("stats_watch", { on }).catch(() => {}) : Promise.resolve());
export const waState = () => (inTauri ? invoke<WaState>("wa_state") : Promise.resolve(WA_DEMO));
export const waConnect = (show: boolean) =>
  inTauri ? invoke<WaState>("wa_connect", { show }) : Promise.resolve({ ...WA_DEMO, windowVisible: show });
export const waDisconnect = () =>
  inTauri
    ? invoke<WaState>("wa_disconnect")
    : Promise.resolve<WaState>({ status: "disconnected", qr: null, chats: [], activeChat: null, messages: [], windowVisible: false, enabled: false });
export const waSelectChat = (title: string) => (inTauri ? invoke<void>("wa_select_chat", { title }) : Promise.resolve());
export const waSend = (title: string, text: string, replyKey?: string | null) =>
  inTauri ? invoke<string>("wa_send", { title, text, replyKey: replyKey ?? null }) : Promise.resolve("web");

/** Sesli komut: kısayol basılınca "start", bırakınca kayıt (base64 WAV) ya da hata. */
export type VoicePayload = { phase: "start" } | { phase: "done"; audio: string | null } | { phase: "error"; message: string };

/** Oyun açıldı (mins = 0) ya da mola vakti geldi (mins = oynanan dakika). */
export interface GamePeekPayload {
  app: string;
  mins: number;
}

/** Tam ekran oyundan çıkınca oturum özeti. */
export interface GamePayload {
  app: string;
  secs: number;
  peakCpu: number;
  peakMem: number;
}

/** Windows Hello (PIN, parmak izi, yüz) ile doğrula; Hello yoksa "unavailable" hatası */
/** Studio › Duvar kağıtları: resmi (JPEG, base64) Resimler › Nook'a kaydedip masaüstü arka planı yap */
export const setWallpaper = (id: string) => (inTauri ? invoke<string>("set_wallpaper", { id }) : Promise.reject(new Error("yalnızca masaüstü uygulamasında")));

export const verifyWindowsUser = (message: string) => (inTauri ? invoke<boolean>("verify_windows_user", { message }) : Promise.resolve(true));
/** Windows'un bildirim kaydı okunabiliyor mu (null: henüz denenmedi) */
export const notifyStatus = () => (inTauri ? invoke<boolean | null>("notify_status") : Promise.resolve(true));
export const fileIcon = (path: string, size = 48) => (inTauri ? invoke<string | null>("file_icon", { path, size }) : Promise.resolve(null));
export const captureScreen = () => (inTauri ? invoke<string>("capture_screen") : Promise.reject(new Error(tt("yalnızca uygulamada"))));
export const voiceStart = () => (inTauri ? invoke<boolean>("voice_start") : Promise.resolve(false));
export const voiceStop = () => (inTauri ? invoke<string | null>("voice_stop") : Promise.resolve(null));

/** Yerel konuşma tanıma (Whisper): model indirildi mi, iniyor mu, bellekte mi */
export interface SttStatus {
  installed: boolean;
  downloading: boolean;
  progress: number;
  loaded: boolean;
}
const STT_DEMO: SttStatus = { installed: false, downloading: false, progress: 0, loaded: false };
export const sttStatus = () => (inTauri ? invoke<SttStatus>("stt_status") : Promise.resolve(STT_DEMO));
export const sttDownload = () => (inTauri ? invoke<void>("stt_download") : noop());
export const sttDelete = () => (inTauri ? invoke<SttStatus>("stt_delete") : Promise.resolve(STT_DEMO));
export const sttPreload = () => (inTauri ? invoke<void>("stt_preload") : noop());
/** Base64 WAV → metin, bu bilgisayarda; `prompt`: tanımaya ipucu olan adlar */
export const sttTranscribe = (audio: string, prompt: string, lang: string) => (inTauri ? invoke<string>("stt_transcribe", { audio, prompt, lang }) : Promise.resolve(""));

/** "Hey Nook": kaç örnek tanıtılmış, dinleyici açık mı */
export interface WakeStatus {
  trained: number;
  listening: boolean;
}
/** Dinleyicinin son duyduğu konuşmanın "Hey Nook"a benzerliği (Ayarlar'daki gösterge) */
export interface WakeHeard {
  score: number;
  woke: boolean;
}
const WAKE_DEMO: WakeStatus = { trained: 0, listening: false };
export const wakeConfig = (enabled: boolean, sensitivity: number) => (inTauri ? invoke<WakeStatus>("wake_config", { enabled, sensitivity }) : Promise.resolve(WAKE_DEMO));
export const wakeStatus = () => (inTauri ? invoke<WakeStatus>("wake_status") : Promise.resolve(WAKE_DEMO));
/** Bir "Hey Nook" örneği kaydeder; toplanan örnek sayısını döner */
export const wakeEnroll = () => (inTauri ? invoke<number>("wake_enroll") : new Promise<number>((r) => setTimeout(() => r(1), 1500)));
export const wakeEnrollReset = () => (inTauri ? invoke<void>("wake_enroll_reset") : noop());
export const wakeEnrollSave = () => (inTauri ? invoke<WakeStatus>("wake_enroll_save") : Promise.resolve({ trained: 3, listening: true }));
export const wakeForget = () => (inTauri ? invoke<WakeStatus>("wake_forget") : Promise.resolve(WAKE_DEMO));
/** Claude Code kurulumu (bkz. src-tauri/src/claude.rs) */
export interface ClaudeSetup {
  /** Bu bilgisayarda Claude Code var mı */
  present: boolean;
  /** Nook'un hook'ları kurulu mu */
  hooked: boolean;
  /** Hook'lar başka bir nook.exe'yi gösteriyor */
  stale: boolean;
  statusline: "nook" | "wrapped" | "other" | "none";
}
const WEB_CLAUDE: ClaudeSetup = { present: true, hooked: typeof location === "undefined" || !location.search.includes("unhooked"), stale: false, statusline: "nook" };
export const claudeSetup = () => (inTauri ? invoke<ClaudeSetup>("claude_setup") : Promise.resolve(WEB_CLAUDE));
/** Yedeğin yolunu döner (settings.json yoksa null) */
export const claudeStatusWrap = (on: boolean) => (inTauri ? invoke<string | null>("claude_status_wrap", { on }) : Promise.resolve(null));
export const claudeConnect = () => (inTauri ? invoke<string | null>("claude_connect") : Promise.resolve(null));
export const claudeDisconnect = () => (inTauri ? invoke<string | null>("claude_disconnect") : Promise.resolve(null));
export const claudeDecide = (id: number, decision: string) => (inTauri ? invoke<void>("claude_decide", { id, decision }) : Promise.resolve());
export const onlineState = () => (inTauri ? invoke<boolean>("online_state") : Promise.resolve(navigator.onLine));
/** 1.1.1.1'e kısa ping (ms); yanıt yoksa null */
export const netPing = () => (inTauri ? invoke<number | null>("net_ping") : Promise.resolve<number | null>(18));
/** Pilin tasarım ve tam dolu kapasitesi (mWh); pil yoksa null */
export interface BatteryHealth {
  design: number;
  full: number;
  cycles: number;
}
export const batteryHealth = () => (inTauri ? invoke<BatteryHealth | null>("battery_health") : Promise.resolve<BatteryHealth | null>({ design: 52_000, full: 45_760, cycles: 214 }));
/** Pencere düzeni: bir uygulama penceresinin yeri (ekranın çalışma alanına göre, fiziksel px) */
export interface WinEntry {
  exe: string;
  title: string;
  monitor: string;
  x: number;
  y: number;
  w: number;
  h: number;
  max: boolean;
}
export const layoutCapture = () => (inTauri ? invoke<WinEntry[]>("layout_capture") : Promise.resolve<WinEntry[]>([]));
export const layoutRestore = (entries: WinEntry[]) =>
  inTauri ? invoke<{ moved: number; missing: string[] }>("layout_restore", { entries }) : Promise.resolve({ moved: entries.length, missing: [] as string[] });

export interface StatsPayload {
  cpu: number;
  memUsed: number;
  memTotal: number;
  netDown: number;
  netUp: number;
  diskUsed: number;
  diskTotal: number;
  battery: { percent: number; charging: boolean } | null;
  /** Pille çalışıyor ya da Windows enerji tasarrufu açık */
  saver: boolean;
  /** Ekran kartı kullanımı (%); ölçülemiyorsa yok */
  gpu?: number | null;
}

export type SysEventKind =
  | "sensitive"
  | "charging"
  | "unplugged"
  | "battery-low"
  | "usb-in"
  | "usb-out"
  | "audio"
  | "screenshot"
  | "device-low"
  | "headset-charging"
  | "fan"
  | "mic"
  | "camera"
  | "download"
  | "chat"
  | "online"
  | "offline"
  | "bt-in"
  | "bt-out"
  | "notify"
  | "translate"
  | "focus"
  | "break"
  | "eye"
  | "water"
  | "game"
  | "play"
  | "update"
  | "argus"
  | "welcome"
  | "fish"
  | "guard"
  | "alert"
  | "calendar"
  | "clip"
  | "shelf"
  | "live"
  | "claude"
  | "phone"
  | "power";

/** Mikrofonu / kamerayı şu an kullanan uygulamalar. */
export interface PrivacyPayload {
  mic: string[];
  camera: string[];
}

export interface DownloadItem {
  id: string;
  name: string;
  received: number;
  speed: number;
}

export interface QuickState {
  wifi: boolean | null;
  bluetooth: boolean | null;
  dark: boolean;
  muted: boolean | null;
  micMuted: boolean | null;
  /** Ana ses seviyesi 0–1 */
  volume: number | null;
  /** Ses çıkış cihazları */
  outputs: AudioOutput[];
  /** Mikrofonlar */
  inputs?: AudioOutput[];
}
export interface AudioOutput {
  id: string;
  name: string;
  default: boolean;
  headphone: boolean;
}
export type QuickKey = "wifi" | "bluetooth" | "dark" | "mute" | "mic";

/** Nook Studio penceresini aç (açıksa öne getir) ve bölüme git */
export const openStudioWindow = (section?: string) =>
  inTauri ? invoke<void>("open_studio", { section: section ?? null }) : Promise.resolve(void window.open(`/?preview=studio${section ? `#${encodeURIComponent(section)}` : ""}`, "_blank"));

/** Studio'dan adayı sohbetle ya da hızlı aramayla aç */

export const quickState = () =>
  inTauri
    ? invoke<QuickState>("quick_state")
    : // Tarayıcı önizlemesi: Wi-Fi/Bluetooth'suz masaüstü
      Promise.resolve<QuickState>({ wifi: null, bluetooth: null, dark: true, muted: false, micMuted: false, volume: 0.45, outputs: [
        { id: "a", name: tt("Hoparlör (Realtek Audio)"), default: true, headphone: false },
        { id: "b", name: tt("Kulaklık (HyperX Cloud)"), default: false, headphone: true },
      ], inputs: [
        { id: "m1", name: tt("Mikrofon (Realtek Audio)"), default: true, headphone: false },
        { id: "m2", name: tt("Kulaklık mikrofonu (HyperX Cloud)"), default: false, headphone: true },
      ] });
export const quickSet = (key: QuickKey, on: boolean) => (inTauri ? invoke<void>("quick_set", { key, on }) : Promise.resolve());
/** Alarm sesi (Windows Alarm01–10). `preview`: tek sefer dinlet. */
/** Sıradaki alarm zamanını Rust'a bildir — tam ekranda ada vakitlice açılsın. */
export const alarmNext = (at: number | null) => (inTauri ? invoke<void>("alarm_next", { at }) : Promise.resolve());

export const alarmRing = (on: boolean, sound = 1, preview = false) =>
  inTauri ? invoke<void>("alarm_ring", { on, sound, preview }) : Promise.resolve();

/** Varsayılan ses çıkışını değiştir */
export const quickOutput = (id: string) => (inTauri ? invoke<void>("quick_output", { id }) : Promise.resolve());
/** Varsayılan mikrofonu değiştir */
export const quickInput = (id: string) => (inTauri ? invoke<void>("quick_input", { id }) : Promise.resolve());
/** Ana ses seviyesi (0–1) */
/** Uygulama bazlı ses (Windows Ses Karıştırıcısı gibi) */
export interface AppVolume {
  key: string;
  name: string;
  path: string | null;
  volume: number;
  muted: boolean;
  active: boolean;
  /** Uygulamaya özel çıkış cihazı (yoksa varsayılan) */
  output?: string | null;
}
export const mixerList = () =>
  inTauri
    ? invoke<AppVolume[]>("mixer_list")
    : // Tarayıcı önizlemesi
      Promise.resolve<AppVolume[]>([
        { key: "spotify", name: "Spotify", path: null, volume: 0.8, muted: false, active: true, output: null },
        { key: "discord", name: "Discord", path: null, volume: 0.6, muted: false, active: true, output: "b" },
        { key: "chrome", name: "Chrome", path: null, volume: 1, muted: true, active: false, output: null },
        { key: "system", name: "Sistem sesleri", path: null, volume: 0.5, muted: false, active: false, output: null },
      ]);
export const mixerSet = (key: string, volume?: number, muted?: boolean) => (inTauri ? invoke<void>("mixer_set", { key, volume, muted }) : Promise.resolve());
/** Uygulamayı bir çıkışa yönlendir; id null → Windows'un varsayılanı */
export const mixerOutput = (key: string, id: string | null) => (inTauri ? invoke<void>("mixer_output", { key, id }) : Promise.resolve());

export const quickVolume = (value: number) => (inTauri ? invoke<void>("quick_volume", { value }) : Promise.resolve());
/** Ekran parlaklığı 0–100 (dizüstü paneli WMI, harici monitörler DDC/CI); desteklenmiyorsa null */
export const brightnessGet = () => (inTauri ? invoke<number | null>("brightness_get") : Promise.resolve(70));
export const brightnessSet = (value: number) => (inTauri ? invoke<void>("brightness_set", { value: Math.round(value) }) : Promise.resolve());
/** lock | screen-off | desktop (her şeyi küçült) | sleep | shutdown | restart */
export const quickAction = (action: "lock" | "screen-off" | "desktop" | "sleep" | "shutdown" | "restart") =>
  inTauri ? invoke<void>("quick_action", { action }) : Promise.resolve();

/** Lukonnect'ten okunan cihazlar (mouse, kulaklık, vantilatör). */
export interface DevicesPayload {
  /** Lukonnect çalışıyor ve durum dosyası taze mi */
  lukonnect: boolean;
  mouse: { percent: number; remainingSec: number } | null;
  headset: { percent: number; charging: string | null } | null;
  fan: { on: boolean; speed: number } | null;
}

export interface SysEvent {
  kind: SysEventKind;
  title: string;
  detail: string;
}

export interface VolumePayload {
  value: number;
  muted: boolean;
}

/** Rust'a giden ayarlar (tamamı frontend'de saklanır). */
export interface NativeSettings {
  monitorMode: "primary" | "follow" | "all" | "fixed";
  monitorName: string | null;
  sleepAfterSec: number;
  shortcut: string;
  /** Ekrana sor */
  askShortcut: string;
  /** Sesli komut (basılı tut) */
  voiceShortcut: string;
  /** Gizlilik kalkanı (aç/kapat) */
  shieldShortcut: string;
  /** Parola kilidi: kalkan yalnızca parolayla kalkar */
  shieldLock: boolean;
  /** Kalkan açılınca mikrofonu sustur */
  shieldMuteMic: boolean;
  /** Kalkan açılınca görüşmedeki uygulamanın sesini kapat */
  shieldMuteCalls: boolean;
  autoScreenshots: boolean;
  hideInFullscreen: boolean;
  /** Oyun açıkken başka bir ekran varsa gizlenmek yerine diğer ekrana geçer */
  gameSecondScreen: boolean;
  /** Oyun açılınca ada gizlenmeden önce kısa özet */
  gameIntro: boolean;
  /** Bu kadar dakikada bir oyun molası hatırlat (0 = kapalı) */
  breakReminderMin: number;
  /** Sürüklenip bırakılan yer (ekrana oranla); yoksa üst orta */
  islandPos: IslandPos | null;
  /** Arayüz ölçeği (0,8–1,5) */
  uiScale: number;
  /** Tepsi menüsünün yazıları (seçili dilde) */
  trayLabels?: { open: string; studio: string; center: string; tour: string; quiet: string; update: string; quit: string };
  /** Dosya sürüklerken fareyi sallayınca raf açılır */
  shelfShake: boolean;
  /** Gezgin'de seçili dosyaları rafa ekle */
  shelfShortcut: string;
  /** Panodakini düz metin olarak yapıştır */
  plainPasteShortcut: string;
  /** Ses çıkışları arasında dön (boş = kapalı) */
  outputShortcut: string;
  /** Kısayolun döndüğü çıkışlar (boşsa hepsi) */
  outputCycle: string[];
  /** Kulaklık çıkınca ses bu seviyeye iner (%; 0 = kapalı) */
  headphoneDrop: number;
  /** Yayın maskesini elle aç / kapat */
  liveShortcut: string;
  /** Hum: çalan şarkıyı bul */
  humShortcut: string;
  /** Parçacık seçici: adada parçacıklar listelenir, seçilen önceki pencereye yapıştırılır (boş = kapalı) */
  snippetShortcut: string;
  /** Ekrandan yazı kopyala: seçilen alandaki yazı panoya (boş = kapalı) */
  ocrShortcut: string;
  /** Otomatik Hum: arkada dinler, bulduklarını kaydeder */
  humAuto: boolean;
  /** Günlük kayıtları kaç gün saklansın */
  logDays: number;
  /** Açık duvar kağıdı döngüsü: resimler sırayla, `everyMin` dakikada bir; `since` döngünün açıldığı an */
  wallpaperCycle: { ids: string[]; everyMin: number; since: number } | null;
  /** Kısayol tuşlarının klavye kısayolları */
  deckHotkeys?: { id: string; accel: string }[];
  /** Tailscale kapanırsa Nook yeniden bağlasın, girişsiz çalışma açılsın */
  tailscaleKeep?: boolean;
  /** Tam ekran oyun öndeyken genel kısayollar (kalkan dışında) bırakılır */
  shortcutsOffInGame?: boolean;
}

/** fx: adanın ortasının yatay yeri, fy: üst kenarının dikey yeri (0 = üste yapışık) — ekran boyuna oranla */
export interface IslandPos {
  fx: number;
  fy: number;
}

export interface MonitorInfo {
  name: string;
  width: number;
  height: number;
  primary: boolean;
}

export interface AppEntry {
  name: string;
  path: string;
}

const noop = () => Promise.resolve();

export const applySettings = (settings: NativeSettings) =>
  inTauri ? invoke<void>("apply_settings", { settings }) : noop();
/** Nook Mobil köprüsü (Ayarlar › Telefon) */
export interface RemoteInfo {
  enabled: boolean;
  running: boolean;
  name: string;
  port: number;
  hosts: string[];
  tailscale: boolean;
  mac: string | null;
  /** Eşleşme QR kodu (SVG); köprü kapalıyken yok */
  qr: string | null;
  /** Nook Mobil'i indirme QR kodu (SVG) */
  appQr: string | null;
  /** Telefondan uzaktan kontrol (ekran, fare, klavye) açık mı */
  control?: boolean;
  /** Telefonun son istek attığı an (ms epoch) */
  lastSeen?: number | null;
  /** Son bağlanan telefonun IP adresi */
  lastIp?: string | null;
}
export const remoteTestNotification = () =>
  inTauri ? invoke<void>("remote_test_notification") : Promise.resolve();
export const remoteInfo = () =>
  inTauri
    ? invoke<RemoteInfo>("remote_info")
    : Promise.resolve<RemoteInfo | null>(
        import.meta.env.DEV ? { enabled: true, running: true, name: "LUKO-PC", port: 47391, hosts: ["100.101.7.12", "192.168.1.34"], tailscale: true, mac: null, qr: null, appQr: null } : null,
      );
/** Telefondan açma (Wake-on-LAN) hazırlığı: Windows tarafındaki ayarlar */
export interface WolStatus {
  adapter: string | null;
  wired: boolean | null;
  fastStartup: boolean;
  /** Sürücü bu ayarı göstermiyorsa null */
  magicPacket: boolean | null;
  wakeArmed: boolean | null;
  vendor: string | null;
  model: string | null;
  /** Dizüstü (BIOS menüleri ve uyanma kuralları farklı) */
  laptop?: boolean;
  modernStandby?: boolean;
  /** Windows açılışta şifre sormadan giriş yapıyor */
  autoLogon?: boolean;
}
export const wolStatus = () =>
  inTauri
    ? invoke<WolStatus>("wol_status")
    : Promise.resolve<WolStatus | null>(
        import.meta.env.DEV ? { adapter: "Realtek PCIe GbE Family Controller", wired: true, fastStartup: true, magicPacket: false, wakeArmed: true, vendor: "ASUSTeK COMPUTER INC.", model: "PRIME B450M-K II" } : null,
      );
/** Yönetici izni ister; reddedilirse "cancelled" hatası */
export const wolFix = () => invoke<WolStatus>("wol_fix");
/** Evden uzaktayken bağlanma (Tailscale) ve dışarıdan açma için gereken bilgiler */
export interface OutsideStatus {
  tailscaleInstalled: boolean;
  tailscaleUp: boolean;
  firewall: boolean;
  lanIp: string | null;
  mac: string | null;
  /** Evin internet adresi */
  wan: string | null;
  /** Play Store'daki Tailscale'in QR kodu (SVG) */
  phoneQr: string | null;
  /** Nook Tailscale'i açık tutar; giriş yapılmamışsa needs-login */
  tailscaleState?: "missing" | "running" | "stopped" | "needs-login" | "starting";
}
export const outsideStatus = () =>
  inTauri
    ? invoke<OutsideStatus>("outside_status")
    : Promise.resolve<OutsideStatus | null>(
        import.meta.env.DEV ? { tailscaleInstalled: true, tailscaleUp: true, firewall: false, lanIp: "192.168.1.5", mac: "58:11:22:DB:FC:60", wan: "213.14.176.118", phoneQr: null } : null,
      );
export const outsideInstallTailscale = () => invoke<void>("outside_install_tailscale");
export const outsideOpenTailscale = () => invoke<void>("outside_open_tailscale");
/** Yönetici izni ister; reddedilirse "cancelled" hatası */
export const outsideFixFirewall = () => invoke<OutsideStatus>("outside_fix_firewall");
/** Dışarıdan açma: modemde UPnP ile uyandırma yönlendirmesi */
export interface WakeOutside {
  on: boolean;
  /** Modemde UPnP bulundu mu (null: denenmedi) */
  upnp: boolean | null;
  target: string | null;
  externalIp: string | null;
  /** Operatör ortak adres veriyor: dışarıdan açma çalışmaz */
  cgnat: boolean;
  error: string | null;
  /** Modemin markası/modeli ve adresi */
  router?: string | null;
  gateway?: string | null;
}
export const wakeOutsideStatus = () =>
  inTauri
    ? invoke<WakeOutside>("wake_outside_status")
    : Promise.resolve<WakeOutside | null>(import.meta.env.DEV ? { on: true, upnp: true, target: "192.168.1.255", externalIp: "213.14.176.118", cgnat: false, error: null } : null);
export const wakeOutsideSet = (on: boolean) => invoke<WakeOutside>("wake_outside_set", { on });
export const remoteSet = (enabled: boolean) => invoke<RemoteInfo>("remote_set", { enabled });
/** Telefon köprüsü açık mı (ucuz: yalnızca ayarı okur) */
export const remoteEnabled = () => (inTauri ? invoke<boolean>("remote_enabled") : Promise.resolve(false));
export const remoteControlSet = (on: boolean) => invoke<RemoteInfo>("remote_control_set", { on });
export const remoteReset = () => invoke<RemoteInfo>("remote_reset");
/** Telefon şu an neleri alabiliyor (claude, clip, find, media) ve pili; eski telefonda `can` boş, pil null */
export interface PhoneLink {
  can: string[];
  battery: { percent: number; charging: boolean; at: number } | null;
}
export const remotePhone = () =>
  inTauri
    ? invoke<PhoneLink>("remote_phone")
    : Promise.resolve<PhoneLink>(import.meta.env.DEV ? { can: ["claude", "clip", "find"], battery: { percent: 72, charging: false, at: Date.now() } } : { can: [], battery: null });
/** Panodaki metin telefona: telefonda "Kopyala" düğmeli bildirim */
export const remotePushClip = (text: string) => (inTauri ? invoke<void>("remote_push_clip", { text }) : Promise.resolve());
/** Telefonumu bul: telefon sessizde de yüksek sesle çalar */
export const remoteFindPhone = () => (inTauri ? invoke<void>("remote_find_phone") : Promise.resolve());
/** Telefona gösterilecek Nook (renk, ad, görünüm) ve kullanılacak Argus profili */
export const remoteProfile = (profile: { color: string; name: string; look: unknown; argusProfile: string }) =>
  inTauri ? invoke<void>("remote_profile", { profile }) : noop();
export const listMonitors = () => (inTauri ? invoke<MonitorInfo[]>("list_monitors") : Promise.resolve([]));
/** Arama açıkken pencere tıklanabilir/odakta kalsın; kapanınca odak önceki uygulamaya döner. */
export const setInteractive = (on: boolean) => (inTauri ? invoke<void>("set_interactive", { on }) : noop());
/** Argus (dizi/film arşivi) — yoksa null */
export const argusSnapshot = (profile: string, today: string, dir: string) =>
  inTauri ? invoke<import("./argus").ArgusSnapshot | null>("argus_snapshot", { profile, today, dir }) : Promise.resolve(null);
export const argusCheckDir = (dir: string) => invoke<string | null>("argus_check_dir", { dir });
/** Filmde `start`: yarım kalan izlemenin Argus'a en son yazılan günü — o izleme bugüne uzatılır (aralık, tekrar izleme sayılmaz) */
export const argusMark = (rowId: string, today: string, season?: number, episode?: number, status?: string, start?: string) =>
  invoke<{ completed: boolean; booted: boolean }>("argus_mark", { rowId, today, season, episode, status, start });
/** Nook'un kendiliğinden yazdığını geri al: bugünün tarihi silinir, `status` verilirse durum ona döner */
export const argusUnmark = (rowId: string, today: string, season?: number, episode?: number, status?: string, restore?: string) =>
  invoke<void>("argus_unmark", { rowId, today, season, episode, status, restore });
/** Yarım kalan filmin kaldığı yeri Argus'a yaz (`clear`: bitti, sil); `day`: Argus'a yazılan gün */
export const argusProgress = (rowId: string, clear: boolean, atMs?: number, durationMs?: number, day?: string) =>
  invoke<void>("argus_progress", { rowId, clear, atMs, durationMs, day });
/** Argus'taki puanı yaz (kriter kimliği → 0–10; kriter yoksa "_genel") */
export const argusRate = (rowId: string, scores: Record<string, number>) => invoke<void>("argus_rate", { rowId, scores });
/** İzlerken Hum'un bulduğu şarkıyı Argus'taki içeriğin Müzikler listesine yazar */
export const argusTmdbSearch = (query: string, lang: string) =>
  inTauri ? invoke<import("./argus").ArgusFresh[]>("argus_tmdb_search", { query, lang }) : Promise.resolve([] as import("./argus").ArgusFresh[]);
export const argusTmdbAdd = (tmdbId: number, mediaType: string) => invoke<string>("argus_tmdb_add", { tmdbId, mediaType });
export const argusAddSong = (rowId: string, season: number | null, episode: number | null, atMs: number | null, approx: boolean, track: import("./hum").HumTrack) =>
  invoke<{ duplicate: boolean }>("argus_add_song", { rowId, season, episode, atMs, approx, track });
/** Adanın sağındaki izleme kartı penceresi (x, y: bu pencereye göre mantıksal konum) */
/** Yan kartın konduğu yer (ada penceresine göre): Rust, kart kendi yanına sığmazsa öbür yana koyar */
export interface CardPlace {
  x: number;
  right: boolean;
}
/** Tam ekranda sol alttaki şarkı bildirimi */
export interface SongToastData {
  id: number;
  title: string;
  artist: string;
  cover: string | null;
  /** Argus'a yazıldığı içerik ve dakika */
  show: string | null;
  minute: number | null;
  /** Varsa alt satırda bu yazar (jenerik sonrası sahne uyarısı) */
  line?: string;
  /** Ekranda kalma süresi (varsayılan 6,5 sn) */
  ms?: number;
}
export const songToast = (data: SongToastData) => invoke<void>("song_toast", { data });
export const argusStingers = (movieId: number) => invoke<{ during: boolean; after: boolean } | null>("argus_stingers", { movieId });
export const argusCard = (show: boolean, x: number, y: number, leftEnd: number) => invoke<CardPlace>("argus_card", { show, x, y, leftEnd });
export const argusInstall = () => invoke<void>("argus_install");
export const argusOpen = () => (inTauri ? invoke<boolean>("argus_open") : Promise.resolve(false));
/** Tanıtım ekranı için pencereyi büyüt; argümansız çağrı varsayılan boyuta döndürür. */
/** Adayı sürüklemeye başla (sol tuş basılıyken çağrılmalı) */
/** Hassas veri: pano hâlâ bu metni tutuyorsa temizle */
export const clipboardClearIf = (text: string) => (inTauri ? invoke<boolean>("clipboard_clear_if", { text }) : Promise.resolve(false));
/** Panoyu boşalt (geçmiş kalır) */
export const clipboardClear = () => (inTauri ? invoke<boolean>("clipboard_clear") : Promise.resolve(false));
/** Geçmişteki görseli / dosyaları yeniden panoya koy */
export const clipboardWriteImage = (path: string) => (inTauri ? invoke<void>("clipboard_write_image", { path }) : Promise.resolve());
export const clipboardWriteFiles = (paths: string[]) => (inTauri ? invoke<void>("clipboard_write_files", { paths }) : Promise.resolve());
/** Geçmişte kalmayan görsel dosyalarını sil */
export const clipboardPrune = (keep: string[]) => (inTauri ? invoke<void>("clipboard_prune", { keep }) : Promise.resolve());
/** "Birlikte aç" penceresi */
export const openWith = (path: string) => (inTauri ? invoke<void>("open_with", { path }) : Promise.resolve());
/** Metni dosyaya yaz (yol kayıt penceresinden) */
export const saveText = (path: string, text: string) => invoke<void>("save_text", { path, text });
/** https adresinden metin indir (takvim aboneliği) */
export const fetchText = (url: string) => (inTauri ? invoke<string>("fetch_text", { url }) : fetch(url).then((r) => r.text()));
/** Geribildirime eklemek için son günlük satırlarını getir */
export const recentLogs = (max = 25) =>
  inTauri ? invoke<string[]>("recent_logs", { max }) : Promise.resolve<string[]>([]);
/** Başka bir programın tuttuğu için kaydedilemeyen kısayollar ("Ctrl+Shift+Space") */
export const shortcutFailures = () => (inTauri ? invoke<string[]>("shortcut_failures") : Promise.resolve<string[]>([]));
/** Günlük kayıtlarının klasörü */
export const logDir = () => (inTauri ? invoke<string>("log_dir") : Promise.resolve(""));

/** Bilgisayardaki birimler (C:, D:, USB) */
export interface DiskVolume {
  root: string;
  label: string;
  used: number;
  total: number;
  removable: boolean;
}
/** Fiziksel disk ve sağlığı */
export interface PhysicalDisk {
  name: string;
  health: "healthy" | "warning" | "unhealthy" | "unknown";
  media: string;
  size: number;
}
export const systemDisks = () =>
  inTauri
    ? invoke<DiskVolume[]>("system_disks")
    : Promise.resolve<DiskVolume[]>([
        { root: "C:\\", label: "Windows", used: 380e9, total: 512e9, removable: false },
        { root: "D:\\", label: "Oyunlar", used: 1.2e12, total: 2e12, removable: false },
        { root: "E:\\", label: "KINGSTON", used: 9e9, total: 32e9, removable: true },
      ]);
export const diskHealth = () =>
  inTauri
    ? invoke<PhysicalDisk[]>("disk_health")
    : Promise.resolve<PhysicalDisk[]>([
        { name: "Samsung SSD 980 PRO", health: "healthy", media: "SSD", size: 1e12 },
        { name: "WDC WD20EZAZ", health: "healthy", media: "HDD", size: 2e12 },
      ]);
export const diskEject = (root: string) => (inTauri ? invoke<void>("disk_eject", { root }) : Promise.resolve());
export const localIp = () => (inTauri ? invoke<string | null>("local_ip") : Promise.resolve("192.168.1.24"));
/** İndirme hızı (Mbit/s) */
export const speedTest = () => (inTauri ? invoke<number>("speed_test") : new Promise<number>((r) => setTimeout(() => r(184.6), 1500)));
/** Gizlilik kalkanını kapat (kalkanın kendisinden: Esc, çift tık) */
export const shieldOff = () => (inTauri ? invoke<void>("shield_off") : Promise.resolve());
/** Kalkanı aç; ask: parola kutusu hemen görünsün (açılış kilidi) */
/** Kalkandaki mikrofon / hoparlör düğmeleri: kalkanca kapalı mı, görüşme var mı */
export interface ShieldMute {
  mic: boolean;
  call: boolean;
  callAvail: boolean;
}
export const shieldState = () => (inTauri ? invoke<ShieldMute>("shield_state") : Promise.resolve<ShieldMute>({ mic: true, call: true, callAvail: true }));
export const shieldSet = (kind: "mic" | "call", muted: boolean) => (inTauri ? invoke<ShieldMute>("shield_set", { kind, muted }) : Promise.resolve<ShieldMute | null>(null));
/** Açılış kilidi: açıkken yalnızca ana ada etkileşimli */
export const setGate = (on: boolean) => (inTauri ? invoke<void>("set_gate", { on }) : Promise.resolve());
export const shieldOn = (ask: boolean) => (inTauri ? invoke<void>("shield_on", { ask }) : Promise.resolve());
/** Bilgisayar ne kadar süredir açık (sn) */
export const systemUptime = () => (inTauri ? invoke<number>("system_uptime") : Promise.resolve(99_999));
/** Adanın solundaki ses kartı penceresi (x, y: bu pencereye göre mantıksal konum) */
export const sideCard = (show: boolean, x: number, y: number, altX: number) => invoke<CardPlace>("side_card", { show, x, y, altX });
/** Öndeki pencerenin başlık çubuğuna tün (uygun pencere yoksa false) */
export const perchStart = () => (inTauri ? invoke<boolean>("perch_start") : Promise.resolve(false));
/** Adanın zemini beyaza döndüyse yeniden şeffaflaştır */
export const clearBackground = () => (inTauri ? invoke<void>("clear_background") : Promise.resolve());
export const perchStop = () => (inTauri ? invoke<void>("perch_stop") : Promise.resolve());
/** Odak bekçisi uyarıyor: tam ekranda da ada görünsün */
export const guardAlert = (on: boolean) => (inTauri ? invoke<void>("guard_alert", { on }) : Promise.resolve());

/** Öndeki pencere (Odak bekçisi) */
export interface ForegroundPayload {
  title: string;
  /** Küçük harf, .exe'siz ("chrome") */
  app: string;
}
/** Arşivin içi (zip, rar) — açmadan */
export interface ArchiveEntry {
  path: string;
  size: number;
  dir: boolean;
  encrypted: boolean;
}
export const archiveList = (path: string) => invoke<{ kind: string; entries: ArchiveEntry[] }>("archive_list", { path });
/** Dosyayı/klasörü geçici klasöre çıkarır, yolunu döner */
export const archiveExtract = (path: string, entry: string) => invoke<string>("archive_extract", { path, entry });
export const islandDrag = () => (inTauri ? invoke<void>("island_drag") : Promise.resolve());
export const setWindowSize = (width?: number, height?: number) => (inTauri ? invoke<void>("set_window_size", { width, height }) : noop());
export const releaseFocus = () => (inTauri ? invoke<void>("release_focus") : noop());
/** Odağı önceki pencereye verip panodaki metni oraya yapıştırır (parçacık seçici) */
export const pastePrevious = () => (inTauri ? invoke<void>("paste_previous") : noop());
export const openPath = (path: string) =>
  inTauri ? invoke<void>("open_path", { path }) : Promise.resolve(void window.open(path, "_blank"));
export const revealPath = (path: string) => (inTauri ? invoke<void>("reveal_path", { path }) : noop());
export const listApps = () => (inTauri ? invoke<AppEntry[]>("list_apps") : Promise.resolve([]));
/** Öndeki pencerenin uygulaması ("chrome", "Code") — günlük için */
export const foregroundApp = () => (inTauri ? invoke<string | null>("foreground_app") : Promise.resolve(null));
/** Açılıştan beri imlecin aldığı yol (fiziksel piksel) */
export const mouseTravel = () => (inTauri ? invoke<number>("mouse_travel") : Promise.resolve(0));
/** Uygulama listesi, 5 dk önbellekli (sesli komutta her seferinde Başlat menüsü taranmasın) */
let appsCache: { at: number; list: Promise<AppEntry[]> } | null = null;
export function appsCached() {
  if (!appsCache || Date.now() - appsCache.at > 5 * 60_000) appsCache = { at: Date.now(), list: listApps().catch(() => []) };
  return appsCache.list;
}
/** Şarkı/videonun YouTube kimliği (ilk arama sonucu); bulunamazsa null */
export const musicFind = (query: string) => (inTauri ? invoke<string | null>("music_find", { query }) : Promise.resolve(null));

/** Windows açılışında başlatma — Rust eklentisi kayıt defterine yazar. */
export async function syncAutostart(want: boolean) {
  // Geliştirme modunda debug exe'yi başlangıca yazma (dev sunucusu olmadan boş açılır).
  if (!inTauri || import.meta.env.DEV) return;
  const on = await autostart.isEnabled();
  // Kayıt yalnızca varlığına bakılarak "açık" sayılır; eski/başka bir exe'yi gösteriyor olabilir.
  // Her açılışta bu exe'nin yoluyla yeniden yaz.
  if (on) await autostart.disable();
  if (want) await autostart.enable();
}

/** Rust'tan gelen "şu an çalan" bilgisi. `artwork` yalnızca parça değişince dolu gelir. */
export interface MediaPayload {
  title: string;
  artist: string;
  album: string;
  /** Kaynak uygulama kimliği (örn. "Spotify.exe") */
  app: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  trackKey: string;
  artwork: string | null;
}

export type MediaAction = "toggle" | "next" | "prev";

/** Çalanı verilen ana (ms) sarar */
export const mediaSeek = (ms: number): Promise<void> => (inTauri ? invoke("media_seek", { ms: Math.max(0, Math.round(ms)) }) : Promise.resolve());

export function mediaControl(action: MediaAction): Promise<void> {
  return inTauri ? invoke("media_control", { action }) : Promise.resolve();
}

/** Webview hazır olunca son durumu (kapak dahil) yeniden iste. */

export function mediaResync(): Promise<void> {
  return inTauri ? invoke("media_resync") : Promise.resolve();
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CursorPayload {
  /** Hangi pencere için (yoksa tarayıcı önizlemesi) — her pencere yalnızca kendininkini dinler */
  label?: string;
  x: number;
  y: number;
  /** İmleç adanın hit rect'i içinde mi (click-through kapalı mı) */
  inside: boolean;
  /** İmleç göz takibi menzilinde mi */
  near: boolean;
  /** Sol tuş ada dışında basılı tutuluyor (pencere/metin/dosya sürükleme) */
  drag?: boolean;
  /** Windows kabuğunda gerçek bir dosya/klasör sürükleniyor */
  fileDrag?: boolean;
}

export interface FileMeta {
  path: string;
  name: string;
  ext: string;
  size: number;
  isDir: boolean;
  isImage: boolean;
}

type Handler<T> = (payload: T) => void;

/** Olaya abone olur; temizleme fonksiyonunu senkron döner (useEffect'e doğrudan verilebilir). */
export function subscribe<T>(event: string, handler: Handler<T>): () => void {
  if (inTauri) {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    // Bu pencereye yönelik ve herkese gönderilen olaylar; başka pencereye (yan kart, öbür ekrandaki
    // ada) gönderilenler gelmez — yoksa ada, ses kartının "imleç bende değil" olayıyla kapanıyordu
    void listen<T>(event, (e) => handler(e.payload), { target: { kind: "WebviewWindow", label: windowLabel } }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }
  const set = webBus.get(event) ?? new Set();
  set.add(handler as Handler<unknown>);
  webBus.set(event, set);
  return () => set.delete(handler as Handler<unknown>);
}

/** `extra`: adaya bağlı ek alan (yandaki Argus kartı) — imleç oradayken de ada açık kalır. */
export function setHitRect(rect: Rect, extra: Rect | null = null): Promise<void> {
  if (inTauri) return invoke("set_hit_rect", { rect, extra });
  webHit = rect;
  return Promise.resolve();
}

export function inspectPaths(paths: string[]): Promise<FileMeta[]> {
  if (inTauri) return invoke<FileMeta[]>("inspect_paths", { paths });
  return Promise.resolve(
    paths.map((name) => ({
      path: name,
      name,
      ext: name.includes(".") ? name.split(".").pop()!.toLowerCase() : "",
      size: 0,
      isDir: false,
      isImage: false,
    })),
  );
}

export const dragIconPath = () => invoke<string>("drag_icon_path");

/** Nook'un kendi yazdığı metin, pano izleyiciden geri geldiğinde listeyi karıştırmasın. */
let selfWritten: string | null = null;
export function consumeSelfWrite(text: string) {
  const mine = selfWritten === text;
  if (mine) selfWritten = null;
  return mine;
}

export async function copyText(text: string) {
  selfWritten = text;
  if (inTauri) await writeText(text);
  else await navigator.clipboard.writeText(text);
}

// ---------------------------------------------------------------------------
// Tarayıcı önizleme modu: Rust tracker/idle/clipboard davranışını taklit eder.
// ---------------------------------------------------------------------------
const webBus = new Map<string, Set<Handler<unknown>>>();
let webHit: Rect = { x: 0, y: 0, width: 0, height: 0 };
const WEB_SLEEP_MS = 30_000;

/** Yalnızca geliştirme önizlemesi: Rust olayını taklit et */
export function devEmit<T>(event: string, payload: T) {
  if (import.meta.env.DEV) webEmit(event, payload);
}

function webEmit<T>(event: string, payload: T) {
  webBus.get(event)?.forEach((h) => h(payload));
}

if (!inTauri && typeof window !== "undefined") {
  let lastInput = Date.now();
  let asleep = false;
  const inRect = (x: number, y: number) =>
    x >= webHit.x && x <= webHit.x + webHit.width && y >= webHit.y && y <= webHit.y + webHit.height;

  window.addEventListener("pointermove", (e) => {
    lastInput = Date.now();
    webEmit<CursorPayload>(EVENTS.cursor, {
      x: e.clientX,
      y: e.clientY,
      inside: inRect(e.clientX, e.clientY),
      near: true,
    });
  });
  document.documentElement.addEventListener("pointerleave", () =>
    webEmit<CursorPayload>(EVENTS.cursor, { x: -1e4, y: -1e4, inside: false, near: false }),
  );
  window.addEventListener("keydown", () => (lastInput = Date.now()));
  document.addEventListener("copy", () => {
    const text = document.getSelection()?.toString().trim();
    if (text) webEmit<ClipPayload>(EVENTS.clipboard, { text, app: "" });
  });
  window.setInterval(() => {
    const now = Date.now() - lastInput > WEB_SLEEP_MS;
    if (now !== asleep) webEmit(EVENTS.idle, (asleep = now));
  }, 1000);
}
