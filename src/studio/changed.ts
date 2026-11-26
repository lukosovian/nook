/**
 * Studio › Ayarlar: hangi satır hangi ayarı değiştiriyor (satır başlığı → ayar anahtarları ve kategorisi).
 * Varsayılandan farklı satırlar mor noktayla işaretlenir, yanında "Varsayılana dön" çıkar; soldaki
 * kategoriler kaç ayarın değiştiğini gösterir. Tek bir ayara bağlanmayan satırlar (dil, anahtarlar, parola,
 * kendiliğinden seçilen model, adanın yeri) burada yok.
 */
import { DEFAULT_SETTINGS, type Settings } from "../store/nook";
import type { CatId } from "../components/panels/SettingsPanel";
import { SHORTCUTS } from "../lib/shortcuts";
import { tt } from "../lib/i18n";

export interface ChangedRow {
  label: string;
  keys: (keyof Settings)[];
  cat: CatId;
}

const R = (cat: CatId, label: string, ...keys: (keyof Settings)[]): ChangedRow => ({ label, keys, cat });

let rows: ChangedRow[] | null = null;

/** Satırların listesi (dil seçilince bir kez kurulur); varsayılanı olmayan anahtarlar atlanır */
export function changedRows(): ChangedRow[] {
  rows ??= [
    R("general", tt("Windows açılınca başlat"), "autostart"),
    R("general", tt("Günün ilk açılışında özet"), "dailySummary"),
    R("general", tt("Nook'un günlüğü"), "diary"),
    R("general", tt("Haftalık günlük"), "weeklyDiary"),
    R("general", tt("Akşam Günü kapat kartı"), "dayClose", "dayCloseAt"),
    R("general", tt("Hangi ekranda"), "monitorMode"),
    R("general", tt("Arayüz boyutu"), "uiScale"),
    R("general", tt("Net yazı"), "clearText"),
    R("general", tt("Daha az hareket"), "calmMotion"),
    R("general", tt("Renk körlüğü paleti"), "colorVision"),
    R("general", tt("Hafif kip"), "lightMode"),
    R("general", tt("\"Hey Nook\" dinlemesi"), "wakeWord"),
    R("island", tt("Uyuma süresi"), "sleepAfterSec"),
    R("island", tt("Ara sıra dışarı çıksın"), "outings"),
    R("island", tt("Ses kartı"), "soundCard"),
    R("island", tt("Pilde yavaşla"), "powerSaver"),
    R("island", tt("Dönünce karşıla"), "welcomeBack"),
    R("island", tt("Sıkılınca oyun teklif etsin"), "playOffers"),
    R("island", tt("Ekranlar arası geçiş"), "moveStyle"),
    R("island", tt("Açılış animasyonu"), "introStyle"),
    R("notify", tt("Windows bildirimleri"), "notifications"),
    R("notify", tt("Sessiz saatler"), "quietHours"),
    R("notify", tt("Kart ekranda kalma süresi"), "notifySecs"),
    R("notify", tt("WhatsApp bildirim kartları"), "whatsappNotify"),
    R("notify", tt("Olay kartları"), "events"),
    R("notify", tt("Ses / parlaklık göstergesi"), "osd"),
    R("notify", tt("Sistem uyarıları"), "sysAlerts"),
    R("notify", tt("İnternet kesildi kapsülü"), "netCapsule"),
    R("notify", tt("Pil bakımı"), "batteryCare"),
    R("notify", tt("Fişi çek"), "batteryHigh"),
    R("notify", tt("Şarja tak"), "batteryLow"),
    R("health", tt("Su hatırlatıcısı"), "waterEvery"),
    R("health", tt("Göz molası"), "eyeBreak"),
    R("health", tt("Duruş & esneme"), "stretchBreak"),
    R("health", tt("Dikkat dağıtana girince uyar"), "focusGuard"),
    R("health", tt("Siteler / uygulamalar"), "focusSites"),
    R("game", tt("Oyunda / tam ekranda gizlen"), "hideInFullscreen"),
    R("game", tt("Tam ekranda ikinci ekrana geç"), "gameSecondScreen"),
    R("game", tt("Oyun açılınca özet"), "gameIntro"),
    R("game", tt("Oyundan çıkınca özet"), "gameSummary"),
    R("game", tt("Oyun molası"), "breakReminderMin"),
    R("privacy", tt("Yayında hassas bölümleri gizle"), "liveMask"),
    R("privacy", tt("Hassas veri koruyucu"), "sensitiveGuard"),
    R("privacy", tt("Sahneler"), "shieldSceneMode"),
    R("privacy", tt("Gelen sahne"), "shieldScene"),
    R("privacy", tt("Kalkan açılınca mikrofonu kapat"), "shieldMuteMic"),
    R("privacy", tt("Görüşmedeysen gelen sesi kapat"), "shieldMuteCalls"),
    R("privacy", tt("Sağ üstte mikrofon / ses düğmeleri ve klik sesi"), "shieldMicFx"),
    R("privacy", tt("Bilgisayar açılınca"), "lockOnBoot"),
    R("voice", tt("Nook'un zekâsı"), "aiProvider"),
    R("voice", tt("Sohbetten hatırlatıcı kur"), "aiReminders"),
    R("voice", tt("Seslenince dinle"), "wakeWord"),
    R("voice", tt("Duyarlılık"), "wakeSensitivity"),
    R("voice", tt("Nook'un sesleri (açılınca, bildirim gelince, sevinince)"), "uiSounds"),
    R("voice", tt("Seslerin yüksekliği"), "uiVolume"),
    R("voice", tt("Alarm sesi"), "alarmSound"),
    R("voice", tt("Şarkı sözleri (lrclib.net)"), "lyrics"),
    R("voice", tt("Kulaklık çıkınca sesi kıs"), "headphoneDrop"),
    R("modules", tt("Kopyaladıktan sonra panoyu boşalt"), "clipAutoClear"),
    R("modules", tt("Pencere düzenleri"), "winLayouts"),
    R("modules", tt("Ekran kilitlenince panoyu boşalt"), "clipClearOnLock"),
    R("modules", tt("Geçmişe almadığı uygulamalar (virgülle)"), "clipIgnore"),
    R("modules", tt("Ekrandan yazı kopyala"), "ocr"),
    R("modules", tt("Kopyadan hatırlatıcı öner"), "clipRemind"),
    R("modules", tt("Ekrandan alınan renk"), "colorFormat", "colorNoHash"),
    R("modules", tt("Karalama sekmesi dokunulmazsa temizlensin"), "padClear"),
    R("modules", tt("Kopyalanan yabancı metni çevir"), "translate"),
    R("modules", tt("Gemini anahtarı yokken MyMemory ile çevir"), "freeTranslate"),
    R("modules", tt("Ekran görüntülerini rafa ekle"), "autoScreenshots"),
    R("modules", tt("Dosya sürüklerken fareyi sallayınca raf açılsın"), "shelfShake"),
    R("modules", tt("Başka yere bırakılan öğe raftan kalksın"), "shelfRemoveAfterDrop"),
    R("modules", tt("Kapalı adada sıradaki etkinliğe geri sayım"), "calCountdown"),
    R("modules", tt("Abone takvimde etkinlikten önce haber ver"), "calRemindExt"),
    R("modules", tt("Toplantıya Katıl düğmesi"), "meetingJoin"),
    R("modules", tt("Hava durumu"), "weather"),
    R("modules", tt("Adada canlı atmosfer"), "weatherAtmosphere"),
    R("modules", tt("Sıklık"), "weatherLevel"),
    R("modules", tt("Otomatik Hum"), "humAuto"),
    R("modules", tt("Yeni bölüm haberleri"), "argusNews"),
    R("modules", tt("İzlediğimi fark et, işaretlemeyi sor"), "argusDetect"),
    R("modules", tt("Jenerik sonrası sahne varsa haber ver"), "argusStinger"),
    R("modules", tt("İzlerken içindeki müzikleri bul (Hum)"), "humWatch"),
    R("modules", tt("Bulunan şarkıyı sol altta göster"), "humToast"),
    ...SHORTCUTS.map((k) => R("shortcuts", k.label, k.key)),
    R("shortcuts", tt("Oyunda kısayolları kapat"), "shortcutsOffInGame"),
    R("shortcuts", tt("Aramada eylem komutları"), "searchActions"),
    R("shortcuts", tt("Yeni otomasyon tetikleyicileri"), "autoTriggersPlus"),
    R("phone", tt("Tailscale'i açık tut"), "tailscaleKeep"),
    R("phone", tt("Claude onayları telefona da gelsin"), "phoneClaudeAsks"),
    R("phone", tt("Panodan telefona gönder"), "phoneClipSend"),
    R("phone", tt("Telefonun pilini göster"), "phoneBattery"),
    R("about", tt("Kaç gün saklansın"), "logDays"),
  ].filter((r) => r.keys.every((k) => k in DEFAULT_SETTINGS));
  return rows;
}

/** Ayar varsayılanından farklı mı (hiç yazılmamışsa varsayılan sayılır) */
export function isChanged(s: Settings, r: ChangedRow): boolean {
  return r.keys.some((k) => s[k] !== undefined && JSON.stringify(s[k]) !== JSON.stringify(DEFAULT_SETTINGS[k]));
}

/** Satırın ayarlarını varsayılana döndüren yama */
export const resetPatch = (r: ChangedRow): Partial<Settings> => Object.fromEntries(r.keys.map((k) => [k, DEFAULT_SETTINGS[k]]));
