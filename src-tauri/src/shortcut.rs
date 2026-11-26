//! Genel kısayollar (imlecin olduğu ekrandaki adada çalışır):
//!  - Hızlı arama (varsayılan Ctrl+Shift+Space)
//!  - Ekrana sor (Ctrl+Shift+A): ekran görüntüsü alınır, sohbet açılır, görüntü soruya eklenir
//!  - Sesli komut (Ctrl+Shift+D, basılı tut): bırakınca kayıt Gemini'ye gider
//!  - Rafa ekle (Ctrl+Alt+S): Gezgin'de seçili dosyalar rafa düşer
//!  - Düz metin yapıştır (Ctrl+Alt+V): panodaki biçim atılır, metin yapıştırılır
//!  - Ses çıkışı (isteğe bağlı): seçili çıkışlar arasında sırayla geçer
//!  - Hum (Ctrl+Alt+M): bilgisayarda çalan şarkıyı bul
//!  - Parçacık seçici (Ctrl+Alt+P): adada parçacıklar listelenir, seçilen önceki pencereye yapıştırılır
//!  - Ekrandan yazı kopyala (Ctrl+Alt+T): ekranda seçilen alandaki yazı panoya
//!  - Kısayol tuşları (isteğe bağlı): basılınca ön yüz o tuşu çalıştırır ("nook://deck-key")

use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::focus;
use crate::imaging;
use crate::state::{Settings, Shared};
use crate::tracker::cursor_position;
use crate::voice;
use crate::window::{self, ISLAND};

/// Ayarlar art arda uygulanınca kayıtlar yarışmasın; aynı set tekrar kaydedilmesin.
static REGISTERED: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Windows'un kaydetmeye izin vermediği (başka bir programın tuttuğu) kısayollar; arkada yeniden denenir
static FAILED: Mutex<Vec<(String, Role)>> = Mutex::new(Vec::new());
/// Şu an Windows'ta kayıtlı olan kısayollarımız (yalnızca bunlar bırakılır; alarmın Esc'ine dokunulmaz)
static BOUND: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[derive(Clone)]
enum Role {
    Search,
    Ask,
    Voice,
    Shield,
    Shelf,
    PlainPaste,
    Output,
    Live,
    Hum,
    Snippets,
    Ocr,
    /// Kısayol tuşu (kimliği)
    Deck(String),
}

#[derive(Clone, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
pub(crate) enum VoiceEvent {
    Start,
    Done { audio: Option<String> },
    Error { message: String },
}

pub fn register(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let mut registered = REGISTERED.lock().unwrap();
    let mut list = vec![
        (settings.shortcut.as_str(), Role::Search),
        (settings.ask_shortcut.as_str(), Role::Ask),
        (settings.voice_shortcut.as_str(), Role::Voice),
        (settings.shield_shortcut.as_str(), Role::Shield),
        (settings.shelf_shortcut.as_str(), Role::Shelf),
        (settings.plain_paste_shortcut.as_str(), Role::PlainPaste),
        (settings.output_shortcut.as_str(), Role::Output),
        (settings.live_shortcut.as_str(), Role::Live),
        (settings.hum_shortcut.as_str(), Role::Hum),
        (settings.snippet_shortcut.as_str(), Role::Snippets),
        (settings.ocr_shortcut.as_str(), Role::Ocr),
    ];
    list.extend(settings.deck_hotkeys.iter().map(|h| (h.accel.as_str(), Role::Deck(h.id.clone()))));
    // "Oyunda kısayolları kapat": tam ekran oyun öndeyken kalkan dışındaki kısayollar bırakılır, tuşlar oyuna gider
    let quiet = settings.shortcuts_off_in_game && app.state::<Arc<Shared>>().game_front.load(std::sync::atomic::Ordering::Relaxed);
    let mut wanted: Vec<String> = list
        .iter()
        .map(|(s, r)| match r {
            Role::Deck(id) => format!("{s}={id}"),
            _ => s.to_string(),
        })
        .collect();
    if quiet {
        wanted.push("oyun".into());
    }
    if *registered == wanted {
        return Ok(());
    }
    let gs = app.global_shortcut();
    for accel in std::mem::take(&mut *BOUND.lock().unwrap()) {
        let _ = gs.unregister(accel.as_str());
    }
    registered.clear();
    if quiet {
        crate::log::write("info", "kısayollar oyun süresince bırakıldı (kalkan dışında)");
    }

    let mut errors = Vec::new();
    let mut failed: Vec<(String, Role)> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for (accel, role) in list {
        if accel.trim().is_empty() || (quiet && !matches!(role, Role::Shield)) {
            continue;
        }
        // Aynı kısayol iki işe verildiyse yalnızca ilki çalışır
        let norm = accel.to_lowercase().replace(' ', "");
        if seen.contains(&norm) {
            errors.push(format!("{accel}: başka bir işte kullanılıyor"));
            continue;
        }
        seen.push(norm);
        if let Err(e) = bind(app, accel, role.clone()) {
            errors.push(format!("{accel}: {e}"));
            failed.push((accel.to_string(), role));
        }
        crate::log::write("info", &format!("kısayol kaydı {accel}: {}", if errors.iter().any(|x| x.starts_with(accel)) { "HATA" } else { "tamam" }));
    }
    *registered = wanted;
    drop(registered);
    set_failed(app, failed);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("Kısayol kaydedilemedi ({})", errors.join(", ")))
    }
}

/// Tam ekran oyun öne geldi ya da arkaya gitti: kısayollar ayara göre bırakılır ya da geri alınır
pub fn game_changed(app: &AppHandle) {
    let settings = app.state::<Arc<Shared>>().settings();
    let _ = register(app, &settings);
}

/// Başka bir programın tuttuğu kısayollar (Windows kaydetmeye izin vermedi)
fn set_failed(app: &AppHandle, list: Vec<(String, Role)>) {
    let accels: Vec<String> = list.iter().map(|(a, _)| a.clone()).collect();
    *FAILED.lock().unwrap() = list;
    let _ = app.emit("nook://shortcut-failed", accels);
}

/// Studio açılınca: şu an kaydedilemeyen kısayollar
#[tauri::command]
pub fn shortcut_failures() -> Vec<String> {
    FAILED.lock().unwrap().iter().map(|(a, _)| a.clone()).collect()
}

/// Kaydedilemeyen kısayollar 20 sn'de bir yeniden denenir: tutan program bırakınca Nook geri alır.
/// Yalnızca o kısayollar denenir; çalışanlar bırakılmaz (boşluğu başka bir program kapmasın).
pub fn spawn_retry(app: AppHandle) {
    let _ = std::thread::Builder::new().name("nook-shortcut-retry".into()).spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(20));
        let guard = REGISTERED.lock().unwrap();
        let pending = FAILED.lock().unwrap().clone();
        if pending.is_empty() {
            continue;
        }
        let still: Vec<(String, Role)> = pending
            .into_iter()
            .filter(|(accel, role)| {
                let ok = bind(&app, accel, role.clone()).is_ok();
                if ok {
                    crate::log::write("info", &format!("kısayol kaydı {accel}: sonradan tamam (tutan program bıraktı)"));
                }
                !ok
            })
            .collect();
        if still.len() != FAILED.lock().unwrap().len() {
            drop(guard);
            set_failed(&app, still);
        }
    });
}

fn bind(app: &AppHandle, accel: &str, role: Role) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(accel, move |app, _shortcut, event| match (&role, event.state()) {
            (Role::Search, ShortcutState::Pressed) => {
                if let Some(label) = open_island(app) {
                    let _ = app.emit_to(label.as_str(), "nook://search", ());
                }
            }
            (Role::Ask, ShortcutState::Pressed) => ask_screen(app),
            (Role::Voice, ShortcutState::Pressed) => {
                if voice::start(app) {
                    let _ = app.emit_to(target(app).as_str(), "nook://voice", VoiceEvent::Start);
                }
            }
            (Role::Voice, ShortcutState::Released) => finish_voice(app),
            (Role::Shield, ShortcutState::Pressed) => crate::shield::toggle(app),
            (Role::Shelf, ShortcutState::Pressed) => shelf_add(app),
            // Tuşlar bırakılınca: basılı Alt/Shift yapıştırmaya karışmasın
            (Role::PlainPaste, ShortcutState::Released) => crate::clipboard::paste_plain(),
            (Role::Output, ShortcutState::Pressed) => crate::quick::cycle_output(app),
            (Role::Live, ShortcutState::Pressed) => {
                let _ = app.emit("nook://share-toggle", ());
            }
            (Role::Hum, ShortcutState::Pressed) => {
                let _ = app.emit("nook://hum-toggle", ());
            }
            (Role::Snippets, ShortcutState::Pressed) => {
                if let Some(label) = open_island(app) {
                    let _ = app.emit_to(label.as_str(), "nook://snippets", ());
                }
            }
            (Role::Ocr, ShortcutState::Pressed) => crate::ocr::start(app),
            (Role::Deck(id), ShortcutState::Pressed) => {
                let _ = app.emit_to(ISLAND, "nook://deck-key", id.clone());
            }
            _ => {}
        })
        .map_err(|e| e.to_string())?;
    BOUND.lock().unwrap().push(accel.to_owned());
    Ok(())
}

/// İmlecin olduğu ekrandaki adanın etiketi; yoksa ana ada.
pub(crate) fn target(app: &AppHandle) -> String {
    let shared = app.state::<Arc<Shared>>().inner().clone();
    let monitors = window::monitors(app);
    // Etiketleri önce kopyala: monitor_of aynı kilidi tekrar alır.
    let labels: Vec<String> = shared.windows.lock().unwrap().keys().filter(|l| l.starts_with(ISLAND)).cloned().collect();
    cursor_position(app)
        .and_then(|(x, y)| window::monitor_at(&monitors, x, y))
        .and_then(|m| {
            labels
                .into_iter()
                .find(|l| window::monitor_of(&shared, l, &monitors).is_some_and(|wm| window::same_monitor(&wm, &m)))
        })
        .unwrap_or_else(|| ISLAND.to_owned())
}

/// Adayı tıklanabilir ve odakta yap (yazı yazılabilsin); etiketini döner.
pub(crate) fn open_island(app: &AppHandle) -> Option<String> {
    let shared = app.state::<Arc<Shared>>().inner().clone();
    focus::remember(&shared);
    let label = target(app);
    let win = app.get_webview_window(&label)?;
    shared.forced.lock().unwrap().insert(label.clone());
    let _ = win.set_ignore_cursor_events(false);
    let _ = win.set_focus();
    crate::log::write("info", &format!("ada açıldı: {label}"));
    Some(label)
}

/// Önce ekranın görüntüsü (ada henüz açılmadan), sonra ada açılır ve görüntü sohbete eklenir.
fn ask_screen(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let shot = imaging::capture(1600);
        crate::log::write("info", &format!("ekrana sor: görüntü {}", match &shot { Ok(s) => format!("{} bayt", s.len()), Err(e) => e.clone() }));
        if let Some(label) = open_island(&app) {
            let _ = app.emit_to(label.as_str(), "nook://ask-screen", shot.ok());
        }
    });
}

fn finish_voice(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let label = target(&app);
        let ev = match voice::stop() {
            Ok(audio) => VoiceEvent::Done { audio },
            Err(message) => VoiceEvent::Error { message },
        };
        let _ = app.emit_to(label.as_str(), "nook://voice", ev);
    });
}

/// Gezgin'de seçili dosyaları rafa ekle; seçim yoksa rafı aç
fn shelf_add(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let paths = crate::shell::explorer_selection();
        crate::log::write("info", &format!("rafa ekle: {} öğe", paths.len()));
        let _ = app.emit_to(target(&app).as_str(), "nook://shelf-add", paths);
    });
}
