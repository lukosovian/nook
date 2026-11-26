//! Argus entegrasyonu — kullanıcının dizi/film arşivi (masaüstündeki `Argus` klasörü).
//!  - Okuma: Argus'un `data/` dosyalarından, Argus kapalıyken de. Ağır dosyalar (≈10 MB) bir kez
//!    okunup özetlenir; dosyalar değişmedikçe önbellekten döner.
//!  - Yazma: yalnızca Argus'un kendi yerel sunucusu (127.0.0.1:4000) üzerinden — böylece Argus'un
//!    "bütün bölümler izlendi → İzlendi yap", bildirim, izleme saati gibi kuralları aynen çalışır.
//!    Argus kapalıysa sunucusu görünmez başlatılır, iş bitince kapatılır.
//! Argus olmayan bilgisayarda hiçbir komut bir şey yapmaz (frontend bölümü gizler).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

const API: &str = "http://127.0.0.1:4000";
/// Görünmez başlatılan sunucunun hazır olmasını en fazla bu kadar bekle
const BOOT_WAIT: Duration = Duration::from_secs(20);
/// Takvimde kaç gün ileriye bakılır
const UPCOMING_DAYS: i64 = 14;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ep {
    season: u32,
    episode: u32,
    name: String,
    date: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Series {
    /// Yayınlanmış bölüm sayısı ve bunlardan izlenenler
    aired: u32,
    seen: u32,
    /// En son izlenen bölümün sırası (1'den) — ilerleme çubuğu için
    position: u32,
    /// İzlenecek sıradaki (yayınlanmış, izlenmemiş ilk) bölüm
    next: Option<Ep>,
    /// En son yayınlanan bölüm (bugün çıktıysa "yeni bölüm")
    latest: Option<Ep>,
    /// Önümüzdeki günlerde çıkacak bölümler
    upcoming: Vec<Ep>,
    /// Son izleme günü (YYYY-MM-DD)
    last_seen: Option<String>,
    /// Bugün izlendi diye işaretlenmiş bölümler ("1-3") — işaretli bölüm için tekrar sorulmasın
    seen_today: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    id: String,
    title: String,
    original: Option<String>,
    status: Option<String>,
    kind: Option<String>,
    genres: Vec<String>,
    release: Option<String>,
    runtime: Option<f64>,
    score: Option<f64>,
    /// Kriter kimliği → puan (kriter yoksa "_genel")
    scores: HashMap<String, f64>,
    /// Afişin dosya yolu (asset protokolüyle gösterilir)
    poster: Option<String>,
    /// Argus'un "son izlenenler" listesindeki zaman (ms)
    recent: Option<i64>,
    /// Filmler için izleme günleri
    watch_dates: Vec<String>,
    series: Option<Series>,
    /// TMDB kimliği ("movie:123" / "tv:456") — Argus'un tmdb.json'undan
    tmdb: Option<String>,
    /// Yarım kalan film: { atMs, durationMs, day } — Argus'un progress.json'undan
    resume: Option<Value>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    profiles: Vec<String>,
    /// Argus'un bulunduğu klasör
    dir: String,
    profile: String,
    profile_id: String,
    board_id: String,
    /// Argus şu an açık mı (yerel sunucusu cevap veriyor mu)
    running: bool,
    items: Vec<Item>,
    /// Gün → o gün izlenen bölüm sayısı (son 60 gün)
    episode_days: HashMap<String, u32>,
    /// Durum sütununun seçenekleri (Argus'taki sırayla) — izledikten sonra hangisi işaretlensin
    statuses: Vec<String>,
    /// Puan sütununun kriterleri (kimlik, ad); boşsa tek genel puan. Puan sütunu yoksa None
    rating: Option<Vec<(String, String)>>,
}

/// Yazmak için gereken sütun/seçenek kimlikleri
#[derive(Clone, Default)]
struct Meta {
    durum: Option<String>,
    izlendi: Option<String>,
    izleme: Option<String>,
    puan: Option<String>,
    /// (seçenek kimliği, etiket)
    statuses: Vec<(String, String)>,
}

struct Cache {
    key: String,
    snap: Snapshot,
    meta: Meta,
}

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

/// Bir klasör Argus kök klasörü mü. data/ ilk profil açılınca oluşur — yeni kurulumda olmayabilir.
fn is_argus(d: &Path) -> bool {
    d.join("app").join("server").join("index.js").is_file() && d.join("app").join("package.json").is_file()
}

/// Kullanıcının elle seçtiği klasör (Ayarlar), bulunan klasör ve son tarama zamanı
static CUSTOM: Mutex<Option<PathBuf>> = Mutex::new(None);
static FOUND: Mutex<Option<PathBuf>> = Mutex::new(None);
static LAST_SCAN: Mutex<Option<Instant>> = Mutex::new(None);
static DISK_SCANNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Bulunamazsa kısayol/işlem kontrolü en fazla bu sıklıkla tekrarlanır
const RESCAN: Duration = Duration::from_secs(600);

/// Argus nerede? Seçilen klasör › önceden bulunan › masaüstleri › kısayollar/çalışan Argus › kısa tarama.
pub fn argus_dir() -> Option<PathBuf> {
    if let Some(c) = CUSTOM.lock().unwrap().clone().filter(|c| is_argus(c)) {
        return Some(c);
    }
    if let Some(f) = FOUND.lock().unwrap().clone().filter(|f| is_argus(f)) {
        return Some(f);
    }
    let quick = desktops().into_iter().map(|d| d.join("Argus")).find(|d| is_argus(d));
    let found = quick.or_else(|| {
        let mut last = LAST_SCAN.lock().unwrap();
        if last.is_some_and(|t| t.elapsed() < RESCAN) {
            return None;
        }
        *last = Some(Instant::now());
        drop(last);
        // Disk taraması oturum başına bir kez: Argus'u olmayan bilgisayarda sürekli disk gezmesin
        from_shortcuts_and_processes().or_else(|| (!DISK_SCANNED.swap(true, std::sync::atomic::Ordering::Relaxed)).then(scan).flatten())
    })?;
    *FOUND.lock().unwrap() = Some(found.clone());
    Some(found)
}

/// Ayarlardan seçilen klasör (boş = otomatik)
pub fn set_custom(dir: Option<String>) {
    *CUSTOM.lock().unwrap() = dir.filter(|d| !d.trim().is_empty()).map(PathBuf::from);
}

/// Seçilen klasör (ya da onun içindeki/üstündeki) Argus mu — Ayarlar'daki "Klasörü seç" için
#[tauri::command(async)]
pub fn argus_check_dir(dir: String) -> Option<String> {
    let p = PathBuf::from(dir);
    root_of(&p).or_else(|| ["Argus", "ARGUS"].iter().map(|n| p.join(n)).find(|d| is_argus(d))).map(|d| d.to_string_lossy().into_owned())
}

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").map(PathBuf::from)
}

/// Gerçek Masaüstü (OneDrive'a taşınmış olabilir) + bilinen yerler
fn desktops() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        if let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") {
            if let Ok(v) = k.get_value::<String, _>("Desktop") {
                let expanded = v.replace("%USERPROFILE%", &home().unwrap_or_default().to_string_lossy());
                out.push(PathBuf::from(expanded));
            }
        }
    }
    if let Some(h) = home() {
        out.push(h.join("Desktop"));
        for od in ["OneDrive", "OneDrive - Personal"] {
            out.push(h.join(od).join("Desktop"));
            out.push(h.join(od).join("Masaüstü"));
        }
    }
    out
}

/// Bir yoldan yukarı çıkarak Argus kökünü bul (ör. ...\Argus\app\launcher\baslat.ps1 → ...\Argus)
fn root_of(path: &Path) -> Option<PathBuf> {
    path.ancestors().take(7).find(|a| is_argus(a)).map(Path::to_path_buf)
}

/// Argus'un masaüstü/Başlat kısayolları (ARGUS.lnk) ve çalışan Argus işlemleri.
/// PowerShell/COM kullanmaz: gizli betik çalıştırmak antivirüslerde yanlış alarma yol açıyordu.
fn from_shortcuts_and_processes() -> Option<PathBuf> {
    shortcut_targets().into_iter().chain(running_exes()).find_map(|p| root_of(&p))
}

/// Adında "argus" geçen .lnk dosyalarının içindeki yollar (hedef ve çalışma klasörü .lnk'de düz metin durur)
fn shortcut_targets() -> Vec<PathBuf> {
    let mut dirs = desktops();
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    if let Some(p) = env("PUBLIC") {
        dirs.push(p.join("Desktop"));
    }
    if let Some(p) = env("APPDATA") {
        dirs.push(p.join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Some(p) = env("ProgramData") {
        dirs.push(p.join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    let mut lnks = Vec::new();
    for d in dirs {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                if let Ok(sub) = std::fs::read_dir(&p) {
                    lnks.extend(sub.flatten().map(|e| e.path()));
                }
            } else {
                lnks.push(p);
            }
        }
    }
    let mut out = Vec::new();
    for l in lnks {
        let name = l.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !name.ends_with(".lnk") || !name.contains("argus") {
            continue;
        }
        if let Ok(bytes) = std::fs::read(&l) {
            out.extend(lnk_paths(&bytes));
        }
    }
    out
}

/// .lnk baytlarından "X:\..." biçimli yolları çıkarır (ANSI ve UTF-16 parçalar)
fn lnk_paths(bytes: &[u8]) -> Vec<PathBuf> {
    let mut texts: Vec<String> = Vec::new();
    let mut cur = String::new();
    for &b in bytes {
        if (0x20..0x7f).contains(&b) {
            cur.push(b as char);
        } else if !cur.is_empty() {
            texts.push(std::mem::take(&mut cur));
        }
    }
    texts.push(cur);
    let mut cur16: Vec<u16> = Vec::new();
    for ch in bytes.chunks_exact(2) {
        let u = u16::from_le_bytes([ch[0], ch[1]]);
        if u >= 0x20 && u != 0xffff && !(0xd800..0xe000).contains(&u) {
            cur16.push(u);
        } else if !cur16.is_empty() {
            texts.push(String::from_utf16_lossy(&std::mem::take(&mut cur16)));
        }
    }
    texts.push(String::from_utf16_lossy(&cur16));
    texts
        .into_iter()
        .filter_map(|t| {
            let i = t.find(":\\")?;
            let start = i.checked_sub(1)?;
            Some(PathBuf::from(t[start..].trim_matches('"').trim()))
        })
        .collect()
}

/// Çalışan electron/node işlemlerinin dosya yolları
#[cfg(windows)]
fn running_exes() -> Vec<PathBuf> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut e) != 0;
        while ok {
            let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
            let name = String::from_utf16_lossy(&e.szExeFile[..len]).to_lowercase();
            if name == "electron.exe" || name == "node.exe" {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, e.th32ProcessID);
                if !h.is_null() {
                    let mut buf = [0u16; 1024];
                    let mut n = buf.len() as u32;
                    if QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut n) != 0 {
                        out.push(PathBuf::from(String::from_utf16_lossy(&buf[..n as usize])));
                    }
                    CloseHandle(h);
                }
            }
            ok = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
    }
    out
}

#[cfg(not(windows))]
fn running_exes() -> Vec<PathBuf> {
    Vec::new()
}

/// Belgeler, İndirilenler, ev klasörü ve sürücü köklerinde kısa tarama: kökün kendisi, alt klasörleri
/// ve adında "argus" geçen ikinci seviye klasörler.
fn scan() -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(h) = home() {
        for d in ["Documents", "Downloads", "OneDrive", "source", "Projects", "Projeler"] {
            roots.push(h.join(d));
        }
        roots.push(h.clone());
    }
    roots.extend(desktops());
    for letter in b'C'..=b'Z' {
        let r = PathBuf::from(format!("{}:\\", letter as char));
        if r.is_dir() {
            roots.push(r);
        }
    }
    let skip = |n: &str| {
        let n = n.to_lowercase();
        n.starts_with('.')
            || ["appdata", "windows", "program files", "program files (x86)", "programdata", "$recycle.bin", "node_modules", "system volume information"].contains(&n.as_str())
    };
    for root in roots {
        if is_argus(&root) {
            return Some(root);
        }
        let Ok(level1) = std::fs::read_dir(&root) else { continue };
        for e in level1.flatten().filter(|e| e.path().is_dir()) {
            if skip(&e.file_name().to_string_lossy()) {
                continue;
            }
            let p = e.path();
            if is_argus(&p) {
                return Some(p);
            }
            if let Ok(level2) = std::fs::read_dir(&p) {
                for e2 in level2.flatten() {
                    if e2.file_name().to_string_lossy().to_lowercase().contains("argus") && is_argus(&e2.path()) {
                        return Some(e2.path());
                    }
                }
            }
        }
    }
    None
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn mtime(path: &Path) -> u128 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn s(v: &Value) -> Option<String> {
    match v {
        Value::String(x) if !x.trim().is_empty() => Some(x.trim().to_owned()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn num(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(x) => x.trim().replace(',', ".").parse().ok(),
        _ => None,
    }
}

/// "YYYY-MM-DD" + gün
fn add_days(day: &str, n: i64) -> String {
    let p: Vec<i64> = day.split('-').filter_map(|x| x.parse().ok()).collect();
    if p.len() != 3 {
        return day.to_owned();
    }
    // Gün sayısına çevir (proleptik Gregoryen), ekle, geri çevir
    let (y, m, d) = (p[0], p[1], p[2]);
    let a = (14 - m) / 12;
    let (yy, mm) = (y + 4800 - a, m + 12 * a - 3);
    let jdn = d + (153 * mm + 2) / 5 + 365 * yy + yy / 4 - yy / 100 + yy / 400 - 32045 + n;
    let a = jdn + 32044;
    let b = (4 * a + 3) / 146097;
    let c = a - 146097 * b / 4;
    let d2 = (4 * c + 3) / 1461;
    let e = c - 1461 * d2 / 4;
    let m2 = (5 * e + 2) / 153;
    let day = e - (153 * m2 + 2) / 5 + 1;
    let month = m2 + 3 - 12 * (m2 / 10);
    let year = 100 * b + d2 - 4800 + m2 / 10;
    format!("{year:04}-{month:02}-{day:02}")
}

fn profiles(dir: &Path) -> Vec<(String, String)> {
    read_json(&dir.join("data").join("profile.json"))
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|p| Some((s(p.get("id")?)?, s(p.get("username")?)?)))
        .collect()
}

fn options(prop: Option<&Value>) -> HashMap<String, String> {
    prop.and_then(|p| p.get("options"))
        .and_then(|o| o.as_array())
        .map(|a| a.iter().filter_map(|o| Some((s(o.get("id")?)?, s(o.get("label").or(o.get("name"))?)?))).collect())
        .unwrap_or_default()
}

/// Argus'un sütun görevleri (app/server/roles.js ile aynı tablo ve çözüm sırası:
/// açık kayıt → eski statMapping → varsayılan ad). (görev, türler, varsayılan ad, eski anahtar)
const ROLE_DEFS: &[(&str, &[&str], &str, Option<&str>)] = &[
    ("durum", &["select"], "Durum", Some("durumId")),
    ("kategori", &["select"], "Kategori", Some("kategoriId")),
    ("tur", &["multiselect", "select"], "Tür", Some("turId")),
    ("vizyon", &["date"], "Vizyon Tarihi", Some("vizyonId")),
    ("izlemeTarihi", &["multidate", "date"], "İzleme Tarihi", None),
    ("sure", &["number"], "Süre", Some("sureId")),
    ("puan", &["rating"], "Puan", Some("puanId")),
    ("orjinalAdi", &["text"], "Orjinal Adı", None),
    ("poster", &["image"], "Poster", None),
];

const STATUS_LABELS: [(&str, &str); 3] = [("izlenecek", "İzlenecek"), ("izleniyor", "İzleniyor"), ("izlendi", "İzlendi")];

fn same_name(a: &str, b: &str) -> bool {
    let n = |x: &str| x.trim().replace('İ', "i").replace('I', "ı").to_lowercase().replace('\u{307}', "");
    n(a) == n(b)
}

fn resolve_role<'a>(board: &'a Value, key: &str) -> Option<&'a Value> {
    let &(_, types, name, legacy) = ROLE_DEFS.iter().find(|d| d.0 == key)?;
    let props = board.get("properties")?.as_array()?;
    let typed = |p: &&Value| p.get("type").and_then(|t| t.as_str()).is_some_and(|t| types.contains(&t));
    let by_id = |id: &str| props.iter().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(id));
    // null = kullanıcı bu görevi bilerek kapattı
    match board.pointer(&format!("/roles/{key}")) {
        Some(Value::Null) => return None,
        Some(Value::String(id)) => {
            if let Some(p) = by_id(id) {
                return typed(&p).then_some(p);
            }
        }
        _ => {}
    }
    if let Some(l) = legacy {
        match board.pointer(&format!("/statMapping/{l}")) {
            Some(Value::Null) => return None,
            Some(Value::String(id)) => {
                if let Some(p) = by_id(id).filter(typed) {
                    return Some(p);
                }
            }
            _ => {}
        }
    }
    props.iter().find(|p| typed(p) && same_name(p.get("name").and_then(|v| v.as_str()).unwrap_or(""), name))
}

/// Durum sütunundaki İzlenecek/İzleniyor/İzlendi seçeneğinin kimliği (önce statusOptions, sonra etiket)
fn status_option(board: &Value, durum: Option<&Value>, key: &str) -> Option<String> {
    let opts = durum?.get("options")?.as_array()?;
    let has = |id: &str| opts.iter().any(|o| o.get("id").and_then(|v| v.as_str()) == Some(id));
    if let Some(id) = board.pointer(&format!("/statusOptions/{key}")).and_then(|v| v.as_str()).filter(|id| has(id)) {
        return Some(id.to_owned());
    }
    let label = STATUS_LABELS.iter().find(|(k, _)| *k == key)?.1;
    opts.iter()
        .find(|o| same_name(o.get("label").or(o.get("name")).and_then(|v| v.as_str()).unwrap_or(""), label))
        .and_then(|o| s(o.get("id")?))
}

fn build(dir: &Path, pid: &str, pname: &str, all: Vec<String>, today: &str) -> Option<(Snapshot, Meta)> {
    let pdir = dir.join("data").join("profiles").join(pid);
    let boards = read_json(&pdir.join("boards.json"))?;
    // Medya arşivi: Durum sütunu çözülebilen ilk arşiv
    let board = boards.as_array()?.iter().find(|b| resolve_role(b, "durum").is_some())?;
    let board_id = s(board.get("id")?)?;
    let props: Vec<&Value> = board.get("properties")?.as_array()?.iter().collect();
    let by_name = |names: &[&str]| {
        props.iter().copied().find(|p| {
            let n = p.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            names.iter().any(|x| n.contains(x))
        })
    };
    let role = |r: &str| resolve_role(board, r);
    let pid_of = |p: Option<&Value>| p.and_then(|p| s(p.get("id")?));

    let title_id = board
        .get("titlePropertyId")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
        .or_else(|| props.iter().find(|p| p.get("type").and_then(|v| v.as_str()) == Some("title")).and_then(|p| s(p.get("id")?)))
        .unwrap_or_default();
    let original_id = pid_of(role("orjinalAdi").or_else(|| by_name(&["orjinal", "original", "orijinal"])));
    let durum = role("durum");
    let kategori = role("kategori");
    let tur = role("tur");
    let mut durum_opts = options(durum);
    let order: Vec<String> = durum
        .and_then(|d| d.get("options"))
        .and_then(|o| o.as_array())
        .map(|a| a.iter().filter_map(|o| s(o.get("id")?)).collect())
        .unwrap_or_default();
    // İzlenecek/İzleniyor/İzlendi seçenekleri farklı adlandırılmışsa (Argus'ta statusOptions) standart ada çevir
    for (key, label) in STATUS_LABELS {
        if let Some(id) = status_option(board, durum, key) {
            durum_opts.insert(id, label.to_owned());
        }
    }
    let statuses: Vec<(String, String)> = order.iter().filter_map(|id| Some((id.clone(), durum_opts.get(id)?.clone()))).collect();
    let kat_opts = options(kategori);
    let tur_opts = options(tur);
    let (durum_id, kat_id, tur_id) = (pid_of(durum), pid_of(kategori), pid_of(tur));
    let vizyon_id = pid_of(role("vizyon"));
    let sure_id = pid_of(role("sure"));
    let puan_prop = role("puan");
    let puan_id = pid_of(puan_prop);
    let rating = puan_prop.map(|p| {
        p.get("criteria")
            .and_then(|c| c.as_array())
            .map(|a| a.iter().filter_map(|c| Some((s(c.get("id")?)?, s(c.get("name")?)?))).collect())
            .unwrap_or_default()
    });
    let izleme_id = pid_of(role("izlemeTarihi"));
    let poster_id = pid_of(role("poster").or_else(|| by_name(&["poster", "afiş"]))).or_else(|| board.get("coverPropertyId").and_then(s));
    let izlendi = status_option(board, durum, "izlendi");

    let rows = read_json(&pdir.join("rows").join(format!("{board_id}.json")))?;
    let episodes = read_json(&pdir.join("episodes.json")).unwrap_or(Value::Null);
    let watched = read_json(&pdir.join("watched.json")).unwrap_or(Value::Null);
    let progress = read_json(&pdir.join("progress.json")).unwrap_or(Value::Null);
    let recent: HashMap<String, i64> = read_json(&pdir.join("recent-watch.json"))
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|r| Some((s(r.get("rowId")?)?, r.get("t")?.as_i64()?)))
        .collect();
    // Satır → TMDB kimliği: oynatıcıdaki ad Argus'takinden farklı dilde olsa da tanınsın
    let tmdb_refs = read_json(&pdir.join("tmdb.json")).unwrap_or(Value::Null);
    let medya = dir.join("medya");
    let horizon = add_days(today, UPCOMING_DAYS);
    let since = add_days(today, -60);

    let mut episode_days: HashMap<String, u32> = HashMap::new();
    if let Some(w) = watched.as_object() {
        for eps in w.values().filter_map(|v| v.as_object()) {
            for dates in eps.values().filter_map(|v| v.as_array()) {
                for d in dates.iter().filter_map(|d| d.as_str()) {
                    if d >= since.as_str() {
                        *episode_days.entry(d.to_owned()).or_default() += 1;
                    }
                }
            }
        }
    }

    let mut items = Vec::new();
    for row in rows.as_array()? {
        let Some(id) = row.get("id").and_then(s) else { continue };
        let Some(vals) = row.get("values").and_then(|v| v.as_object()) else { continue };
        let get = |k: &Option<String>| k.as_ref().and_then(|k| vals.get(k));
        let Some(title) = vals.get(&title_id).and_then(s) else { continue };
        let label = |k: &Option<String>, opts: &HashMap<String, String>| get(k).and_then(|v| v.as_str()).and_then(|o| opts.get(o).cloned());
        let genres = get(&tur_id)
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|o| o.as_str().and_then(|o| tur_opts.get(o).cloned())).collect())
            .unwrap_or_default();
        let score = get(&puan_id).and_then(|v| match v {
            Value::Object(m) => {
                let xs: Vec<f64> = m.values().filter_map(|x| x.as_f64()).collect();
                (!xs.is_empty()).then(|| xs.iter().sum::<f64>() / xs.len() as f64)
            }
            other => num(Some(other)),
        });
        let poster = get(&poster_id)
            .and_then(|v| v.as_str())
            .and_then(|p| p.strip_prefix("/medya/"))
            .map(|f| medya.join(f).to_string_lossy().into_owned());
        let watch_dates = get(&izleme_id)
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|d| d.as_str().map(|d| d.rsplit('/').next().unwrap_or(d).to_owned())).collect())
            .unwrap_or_default();

        let series = episodes.get(&id).and_then(|v| v.as_array()).filter(|a| !a.is_empty()).map(|seasons| {
            let seen_map = watched.get(&id).and_then(|v| v.as_object());
            let is_seen = |k: &str| seen_map.and_then(|m| m.get(k)).and_then(|v| v.as_array()).is_some_and(|a| !a.is_empty());
            let last_seen = seen_map.and_then(|m| {
                m.values().filter_map(|v| v.as_array()).flatten().filter_map(|d| d.as_str()).max().map(str::to_owned)
            });
            let seen_today: Vec<String> = seen_map
                .map(|m| {
                    m.iter()
                        .filter(|(_, v)| v.as_array().is_some_and(|a| a.iter().any(|d| d.as_str() == Some(today))))
                        .map(|(k, _)| k.clone())
                        .collect()
                })
                .unwrap_or_default();
            let (mut aired, mut seen, mut latest, mut upcoming) = (0, 0, None, Vec::new());
            // Yayınlanmış bölümler sırayla: (bölüm, izlendi mi)
            let mut order: Vec<(Ep, bool)> = Vec::new();
            for season in seasons {
                let sn = season.get("seasonNumber").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                if sn < 1 {
                    continue;
                }
                for e in season.get("episodes").and_then(|v| v.as_array()).into_iter().flatten() {
                    let en = e.get("episodeNumber").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    let date = e.get("airDate").and_then(s);
                    let ep = || Ep { season: sn, episode: en, name: e.get("name").and_then(s).unwrap_or_default(), date: date.clone() };
                    match date.as_deref() {
                        Some(d) if d <= today => {
                            aired += 1;
                            latest = Some(ep());
                            let w = is_seen(&format!("{sn}-{en}"));
                            seen += w as u32;
                            order.push((ep(), w));
                        }
                        Some(d) if d <= horizon.as_str() && upcoming.len() < 4 => upcoming.push(ep()),
                        _ => {}
                    }
                }
            }
            // Sıradaki bölüm: en son izlenen bölümden sonraki ilk izlenmemiş bölüm. Eski sezonların
            // tarihleri hatırlanmadığı için boş bırakılmış olabilir — onlar "sıradaki" sayılmaz.
            let last = order.iter().rposition(|(_, w)| *w);
            let from = last.map_or(0, |i| i + 1);
            let next = order[from..].iter().find(|(_, w)| !w).map(|(e, _)| e.clone());
            let position = last.map_or(0, |i| i as u32 + 1);
            Series { aired, seen, position, next, latest, upcoming, last_seen, seen_today }
        });

        items.push(Item {
            original: get(&original_id).and_then(s).filter(|o| o != &title),
            title,
            status: label(&durum_id, &durum_opts),
            kind: label(&kat_id, &kat_opts),
            genres,
            release: get(&vizyon_id).and_then(s),
            runtime: num(get(&sure_id)),
            score,
            scores: match get(&puan_id) {
                Some(Value::Object(m)) => m.iter().filter_map(|(k, v)| Some((k.clone(), v.as_f64()?))).collect(),
                _ => HashMap::new(),
            },
            poster,
            recent: recent.get(&id).copied(),
            watch_dates,
            series,
            tmdb: tmdb_refs.get(&id).and_then(|r| Some(format!("{}:{}", r.get("mediaType")?.as_str()?, r.get("id")?.as_u64()?))),
            resume: progress.get(&id).filter(|v| v.is_object()).cloned(),
            id,
        });
    }

    let snap = Snapshot {
        profiles: all,
        dir: dir.to_string_lossy().into_owned(),
        profile: pname.to_owned(),
        profile_id: pid.to_owned(),
        board_id,
        running: false,
        items,
        episode_days,
        statuses: statuses.iter().map(|(_, l)| l.clone()).collect(),
        rating,
    };
    Some((snap, Meta { durum: durum_id, izlendi, izleme: izleme_id, puan: puan_id, statuses }))
}

fn server_up() -> bool {
    ureq::get(&format!("{API}/api/profiles")).timeout(Duration::from_millis(800)).call().is_ok()
}

/// Argus'un özeti. `profile`: kullanıcı adı (yoksa ilk profil). `today`: yerel gün (YYYY-MM-DD).
#[tauri::command]
pub async fn argus_snapshot(app: AppHandle, profile: Option<String>, today: String, dir: Option<String>) -> Option<Snapshot> {
    tauri::async_runtime::spawn_blocking(move || snapshot_blocking(&app, profile, today, dir))
        .await
        .ok()
        .flatten()
}

/// Özetin kendisi (telefon köprüsü de kullanır)
pub fn snapshot_blocking(app: &AppHandle, profile: Option<String>, today: String, dir: Option<String>) -> Option<Snapshot> {
    set_custom(dir);
    let dir = argus_dir()?;
    let all = profiles(&dir);
    let want = profile.unwrap_or_default().to_lowercase();
    // Profil seçilmemişse (ya da yoksa) en son kullanılan profil
    let active = || {
        all.iter().max_by_key(|(id, _)| {
            let d = dir.join("data").join("profiles").join(id);
            mtime(&d.join("watched.json")).max(mtime(&d.join("recent-watch.json"))).max(mtime(&d.join("boards.json")))
        })
    };
    // Argus kurulu ama henüz profil/arşiv yok: boş özet (panel "Argus'u bir kez aç" der)
    let empty = || Snapshot {
        profiles: all.iter().map(|(_, n)| n.clone()).collect(),
        dir: dir.to_string_lossy().into_owned(),
        profile: String::new(),
        profile_id: String::new(),
        board_id: String::new(),
        running: server_up(),
        items: Vec::new(),
        episode_days: HashMap::new(),
        statuses: Vec::new(),
        rating: None,
    };
    let Some((pid, pname)) = all.iter().find(|(_, n)| n.to_lowercase() == want).or_else(active).cloned() else {
        return Some(empty());
    };
    let pdir = dir.join("data").join("profiles").join(&pid);
    let key = format!(
        "{pid}|{today}|{}|{}|{}|{}|{}",
        mtime(&pdir.join("boards.json")),
        mtime(&pdir.join("rows")),
        mtime(&pdir.join("episodes.json")),
        mtime(&pdir.join("watched.json")),
        mtime(&pdir.join("recent-watch.json")),
    );
    let key = format!("{key}|{}|{}", mtime(&pdir.join("tmdb.json")), mtime(&pdir.join("progress.json")));
    // rows/ klasörünün kendisi dosya yazılınca her zaman değişmeyebilir — dosyaların en yenisi
    let rows_m = std::fs::read_dir(pdir.join("rows"))
        .map(|r| r.flatten().map(|e| mtime(&e.path())).max().unwrap_or(0))
        .unwrap_or(0);
    let key = format!("{key}|{rows_m}");

    let mut cache = CACHE.lock().unwrap();
    if cache.as_ref().map(|c| c.key != key).unwrap_or(true) {
        let Some((snap, meta)) = build(&dir, &pid, &pname, all.iter().map(|(_, n)| n.clone()).collect(), &today) else {
            return Some(empty());
        };
        // Afişler yalnızca bu klasörden okunabilsin
        let _ = app.asset_protocol_scope().allow_directory(dir.join("medya"), false);
        *cache = Some(Cache { key, snap, meta });
    }
    let mut snap = cache.as_ref()?.snap.clone();
    drop(cache);
    snap.running = server_up();
    Some(snap)
}

/// Argus kapalıysa sunucusunu görünmez başlatır; kapsam bitince (Drop) kapatır.
struct Server(Option<Child>);

impl Server {
    fn ensure(dir: &Path) -> Result<Self, String> {
        if server_up() {
            return Ok(Self(None));
        }
        let mut cmd = Command::new("node");
        cmd.arg("server/index.js").current_dir(dir.join("app"));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let child = cmd.spawn().map_err(|e| format!("Argus başlatılamadı (Node.js gerekli): {e}"))?;
        let server = Self(Some(child));
        let start = Instant::now();
        while start.elapsed() < BOOT_WAIT {
            if server_up() {
                return Ok(server);
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        Err("Argus sunucusu açılmadı".into())
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        if let Some(c) = self.0.as_mut() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

fn get_json(path: &str) -> Result<Value, String> {
    ureq::get(&format!("{API}{path}")).timeout(Duration::from_secs(10)).call().map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())
}

fn put_json(path: &str, body: Value) -> Result<Value, String> {
    ureq::put(&format!("{API}{path}")).timeout(Duration::from_secs(10)).send_json(body).map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())
}

fn post_json(path: &str, body: Value) -> Result<Value, String> {
    match ureq::post(&format!("{API}{path}")).timeout(Duration::from_secs(10)).send_json(body) {
        Ok(r) => r.into_json().map_err(|e| e.to_string()),
        // Eski Argus bu uç noktayı bilmiyor
        Err(ureq::Error::Status(404, _)) => Err("old".into()),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SongResult {
    /// Bu şarkı o bölümde az önce zaten eklenmişti
    duplicate: bool,
}

/// Yarım kalan filmin kaldığı yeri Argus'a yazar (detay penceresinde görünür); `clear`: bitti, silinir.
/// `day`: o izleme için Argus'a yazılan gün (yoksa önceki korunur). Eski Argus bu uç noktayı bilmez: sessizce geçilir.
#[tauri::command]
pub async fn argus_progress(row_id: String, clear: bool, at_ms: Option<u64>, duration_ms: Option<u64>, day: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = argus_dir().ok_or("Argus bulunamadı")?;
        let pid = {
            let c = CACHE.lock().unwrap();
            c.as_ref().ok_or("Argus henüz okunmadı")?.snap.profile_id.clone()
        };
        let server = Server::ensure(&dir)?;
        let url = format!("{API}/api/profiles/{pid}/progress/{row_id}");
        let res = if clear {
            ureq::delete(&url).timeout(Duration::from_secs(10)).call().map(|_| ())
        } else {
            ureq::put(&url).timeout(Duration::from_secs(10)).send_json(json!({ "atMs": at_ms, "durationMs": duration_ms, "day": day })).map(|_| ())
        };
        drop(server);
        match res {
            Ok(()) | Err(ureq::Error::Status(404, _)) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// İzlerken Hum'un bulduğu şarkıyı içeriğin "Müzikler" listesine yazar (Argus kapalıysa görünmez açar).
/// `at_ms`: içeriğin kaçıncı ms'sinde çaldı; `approx`: oynatıcı konum vermedi, izlenen süreden tahmin.
#[tauri::command]
pub async fn argus_add_song(row_id: String, season: Option<u32>, episode: Option<u32>, at_ms: Option<u64>, approx: bool, track: Value) -> Result<SongResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = argus_dir().ok_or("Argus bulunamadı")?;
        let pid = {
            let c = CACHE.lock().unwrap();
            c.as_ref().ok_or("Argus henüz okunmadı")?.snap.profile_id.clone()
        };
        let server = Server::ensure(&dir)?;
        let mut body = track.as_object().cloned().unwrap_or_default();
        body.insert("season".into(), json!(season));
        body.insert("episode".into(), json!(episode));
        body.insert("atMs".into(), json!(at_ms));
        body.insert("approx".into(), json!(approx));
        let res = post_json(&format!("/api/profiles/{pid}/songs/{row_id}"), Value::Object(body));
        drop(server);
        let res = res?;
        Ok(SongResult { duplicate: res.get("duplicate").and_then(|v| v.as_bool()).unwrap_or(false) })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkResult {
    /// Argus diziyi kendiliğinden İzlendi yaptı
    completed: bool,
    /// Bu iş için Argus görünmez açıldı
    booted: bool,
}

/// Bir bölümü (season/episode) ya da filmi (ikisi de yoksa) bugün izlendi olarak işaretler.
#[tauri::command]
/// Filmde `start`: yarım kalan izlemenin Argus'a en son yazılan günü — o izleme bugüne uzatılır
/// (başlangıç–bitiş aralığı, tekrar izleme sayılmaz).
pub async fn argus_mark(row_id: String, season: Option<u32>, episode: Option<u32>, status: Option<String>, today: String, start: Option<String>) -> Result<MarkResult, String> {
    tauri::async_runtime::spawn_blocking(move || mark_blocking_with(row_id, season, episode, status, today, start))
        .await
        .map_err(|e| e.to_string())?
}

pub fn mark_blocking(row_id: String, season: Option<u32>, episode: Option<u32>, status: Option<String>, today: String) -> Result<MarkResult, String> {
    mark_blocking_with(row_id, season, episode, status, today, None)
}

/// Tarihin (aralıksa bitişin) günü — Argus aralığı "başlangıç/bitiş" yazar
fn day_of(d: &Value) -> Option<&str> {
    d.as_str().map(|d| d.rsplit('/').next().unwrap_or(d))
}

/// Aralığın başlangıç günü (tek günse kendisi)
fn start_of(d: &Value) -> Option<&str> {
    d.as_str().map(|d| d.split('/').next().unwrap_or(d))
}

fn mark_blocking_with(row_id: String, season: Option<u32>, episode: Option<u32>, status: Option<String>, today: String, start: Option<String>) -> Result<MarkResult, String> {
    let dir = argus_dir().ok_or("Argus bulunamadı")?;
    let (pid, board_id, meta) = {
        let c = CACHE.lock().unwrap();
        let c = c.as_ref().ok_or("Argus henüz okunmadı")?;
        (c.snap.profile_id.clone(), c.snap.board_id.clone(), c.meta.clone())
    };
    // İstenen durum (etiket) → seçenek kimliği
    let status_id = match status.as_deref().filter(|l| !l.trim().is_empty()) {
        Some(l) => Some(meta.statuses.iter().find(|(_, x)| same_name(x, l)).map(|(id, _)| id.clone()).ok_or("Argus'ta bu durum yok")?),
        None => None,
    };
    let server = Server::ensure(&dir)?;
    let booted = server.0.is_some();
    // Kaydın değerlerini sunucudan alıp günceller
    let update_row = |f: &mut dyn FnMut(&mut Map<String, Value>, &mut Vec<String>)| -> Result<(), String> {
        let rows = get_json(&format!("/api/profiles/{pid}/boards/{board_id}/rows"))?;
        let row = rows.as_array().and_then(|a| a.iter().find(|r| r.get("id").and_then(|v| v.as_str()) == Some(&row_id))).ok_or("Kayıt bulunamadı")?;
        let mut values = row.get("values").and_then(|v| v.as_object().cloned()).unwrap_or_default();
        let mut changed = Vec::new();
        f(&mut values, &mut changed);
        put_json(&format!("/api/profiles/{pid}/boards/{board_id}/rows/{row_id}"), json!({ "values": values, "_changed": changed }))?;
        Ok(())
    };
    let completed = match (season, episode) {
        (Some(sn), Some(en)) => {
            let all = get_json(&format!("/api/profiles/{pid}/watched"))?;
            let mut row: Map<String, Value> = all.get(&row_id).and_then(|v| v.as_object().cloned()).unwrap_or_default();
            let key = format!("{sn}-{en}");
            let mut dates: Vec<Value> = row.get(&key).and_then(|v| v.as_array().cloned()).unwrap_or_default();
            if !dates.iter().any(|d| d.as_str() == Some(&today)) {
                dates.push(Value::String(today.clone()));
            }
            row.insert(key, Value::Array(dates));
            let res = put_json(&format!("/api/profiles/{pid}/watched/{row_id}"), Value::Object(row))?;
            let auto = res.get("autoWatched").is_some_and(|v| !v.is_null());
            // Kullanıcının seçtiği durum, Argus'un kendiliğinden verdiğinin önüne geçer
            if let (Some(durum), Some(sid)) = (meta.durum.clone(), status_id.clone()) {
                update_row(&mut |values, changed| {
                    values.insert(durum.clone(), Value::String(sid.clone()));
                    changed.push(durum.clone());
                })?;
            }
            auto
        }
        _ => {
            let (Some(durum), Some(sid)) = (meta.durum.clone(), status_id.clone().or(meta.izlendi.clone())) else {
                return Err("Argus'ta Durum sütunu bulunamadı".into());
            };
            update_row(&mut |values, changed| {
                values.insert(durum.clone(), Value::String(sid.clone()));
                changed.push(durum.clone());
                // İzlediği gün izleme tarihine yazılır (tekrar izlemede yeni tarih eklenir)
                if let Some(iz) = meta.izleme.clone() {
                    let mut dates: Vec<Value> = values.get(&iz).and_then(|v| v.as_array().cloned()).unwrap_or_default();
                    match start.as_deref().filter(|st| *st != today) {
                        // Yarım kalanın devamı: o günde biten kayıt aralık olur ("2026-11-09/2026-11-12")
                        Some(st) => match dates.iter().rposition(|d| day_of(d) == Some(st)) {
                            Some(i) => {
                                let s0 = start_of(&dates[i]).unwrap_or(st).to_owned();
                                dates[i] = Value::String(format!("{s0}/{today}"));
                            }
                            None => dates.push(Value::String(format!("{st}/{today}"))),
                        },
                        None => {
                            if !dates.iter().any(|d| day_of(d) == Some(&today)) {
                                dates.push(Value::String(today.clone()));
                            }
                        }
                    }
                    values.insert(iz.clone(), Value::Array(dates));
                    changed.push(iz);
                }
            })?;
            Some(&sid) == meta.izlendi.as_ref()
        }
    };
    // Bir sonraki özet dosyalardan yeniden okunsun
    drop(server);
    Ok(MarkResult { completed, booted })
}

/// Puanı yazar (Argus'un Puan sütunu: kriter kimliği → 0–10, kriter yoksa "_genel"). Tek puan: tekrar izlemede üstüne yazılır.
#[tauri::command]
pub async fn argus_rate(row_id: String, scores: HashMap<String, f64>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = argus_dir().ok_or("Argus bulunamadı")?;
        let (pid, board_id, puan) = {
            let c = CACHE.lock().unwrap();
            let c = c.as_ref().ok_or("Argus henüz okunmadı")?;
            (c.snap.profile_id.clone(), c.snap.board_id.clone(), c.meta.puan.clone())
        };
        let puan = puan.ok_or("Argus'ta Puan sütunu yok")?;
        let server = Server::ensure(&dir)?;
        let rows = get_json(&format!("/api/profiles/{pid}/boards/{board_id}/rows"))?;
        let row = rows.as_array().and_then(|a| a.iter().find(|r| r.get("id").and_then(|v| v.as_str()) == Some(&row_id))).ok_or("Kayıt bulunamadı")?;
        let mut values = row.get("values").and_then(|v| v.as_object().cloned()).unwrap_or_default();
        values.insert(puan.clone(), json!(scores));
        put_json(&format!("/api/profiles/{pid}/boards/{board_id}/rows/{row_id}"), json!({ "values": values, "_changed": [puan] }))?;
        drop(server);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Nook'un kendiliğinden yazdığını geri alır: bugünün tarihini siler, durumu önceki hâline döndürür
/// (`status`: önceki durumun etiketi; yoksa durum değişmez).
#[tauri::command]
/// `restore`: yazarken bugüne uzatılan aralığın önceki bitişi — geri alınca ona döner.
pub async fn argus_unmark(row_id: String, season: Option<u32>, episode: Option<u32>, status: Option<String>, today: String, restore: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || unmark_blocking(row_id, season, episode, status, today, restore))
        .await
        .map_err(|e| e.to_string())?
}

fn unmark_blocking(row_id: String, season: Option<u32>, episode: Option<u32>, status: Option<String>, today: String, restore: Option<String>) -> Result<(), String> {
    let dir = argus_dir().ok_or("Argus bulunamadı")?;
    let (pid, board_id, meta) = {
        let c = CACHE.lock().unwrap();
        let c = c.as_ref().ok_or("Argus henüz okunmadı")?;
        (c.snap.profile_id.clone(), c.snap.board_id.clone(), c.meta.clone())
    };
    let status_id = status.as_deref().and_then(|l| meta.statuses.iter().find(|(_, x)| same_name(x, l)).map(|(id, _)| id.clone()));
    let server = Server::ensure(&dir)?;
    let drop_today = |dates: &mut Vec<Value>| dates.retain(|d| d.as_str() != Some(&today));
    if let (Some(sn), Some(en)) = (season, episode) {
        let all = get_json(&format!("/api/profiles/{pid}/watched"))?;
        let mut row: Map<String, Value> = all.get(&row_id).and_then(|v| v.as_object().cloned()).unwrap_or_default();
        let key = format!("{sn}-{en}");
        let mut dates: Vec<Value> = row.get(&key).and_then(|v| v.as_array().cloned()).unwrap_or_default();
        drop_today(&mut dates);
        if dates.is_empty() {
            row.remove(&key);
        } else {
            row.insert(key, Value::Array(dates));
        }
        put_json(&format!("/api/profiles/{pid}/watched/{row_id}"), Value::Object(row))?;
    }
    let rows = get_json(&format!("/api/profiles/{pid}/boards/{board_id}/rows"))?;
    let row = rows.as_array().and_then(|a| a.iter().find(|r| r.get("id").and_then(|v| v.as_str()) == Some(&row_id))).ok_or("Kayıt bulunamadı")?;
    let mut values = row.get("values").and_then(|v| v.as_object().cloned()).unwrap_or_default();
    let mut changed = Vec::new();
    if let (Some(durum), Some(sid)) = (meta.durum.clone(), status_id) {
        values.insert(durum.clone(), Value::String(sid));
        changed.push(durum);
    }
    if season.is_none() {
        if let Some(iz) = meta.izleme.clone() {
            let mut dates: Vec<Value> = values.get(&iz).and_then(|v| v.as_array().cloned()).unwrap_or_default();
            // Bugüne uzatılan aralık eski bitişine döner; yoksa bugünün tarihi silinir
            let ranged = restore.as_ref().and_then(|r| {
                let i = dates.iter().position(|d| day_of(d) == Some(&today) && start_of(d) != Some(&today))?;
                let start = start_of(&dates[i])?.to_owned();
                dates[i] = Value::String(if &start == r { start } else { format!("{start}/{r}") });
                Some(())
            });
            // Bugün biten tek gün ya da aralık silinir
            if ranged.is_none() {
                dates.retain(|d| day_of(d) != Some(&today));
            }
            values.insert(iz.clone(), Value::Array(dates));
            changed.push(iz);
        }
    }
    if !changed.is_empty() {
        put_json(&format!("/api/profiles/{pid}/boards/{board_id}/rows/{row_id}"), json!({ "values": values, "_changed": changed }))?;
    }
    drop(server);
    Ok(())
}

/// TMDB'de bulunan içerik (Argus'ta olmayabilir)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbHit {
    /// "movie:123" — Argus kayıtlarındaki `tmdb` ile aynı biçim
    key: String,
    tmdb_id: u64,
    media_type: String,
    /// Arama dilindeki ad
    title: String,
    /// Bilinen bütün adları (yerel, İngilizce, orijinal) — eşleştirme için
    names: Vec<String>,
    year: Option<String>,
    poster: Option<String>,
    popularity: f64,
}

/// Profilin TMDB anahtarı (Argus Ayarlar → API) — yalnızca okunur
fn tmdb_key(dir: &Path, pid: &str) -> Option<String> {
    let v = read_json(&dir.join("data").join("profiles").join(pid).join("api-key.json"))?;
    s(v.get("tmdbApiKey")?).map(|k| k.trim().to_owned()).filter(|k| !k.is_empty())
}

/// Çalan şeyin adını TMDB'de arar (yerel dil + İngilizce, film ve dizi). Çevrimdışıysa boş;
/// Argus'ta TMDB anahtarı girilmemişse "nokey" hatası (frontend kullanıcıya söyler).
#[tauri::command]
pub async fn argus_tmdb_search(query: String, lang: String) -> Result<Vec<TmdbHit>, String> {
    tauri::async_runtime::spawn_blocking(move || tmdb_search_blocking(query, lang))
        .await
        .unwrap_or_else(|_| Ok(Vec::new()))
}

pub fn tmdb_search_blocking(query: String, lang: String) -> Result<Vec<TmdbHit>, String> {
    let Some(dir) = argus_dir() else { return Ok(Vec::new()) };
    let Some(pid) = CACHE.lock().unwrap().as_ref().map(|c| c.snap.profile_id.clone()) else { return Ok(Vec::new()) };
    let Some(key) = tmdb_key(&dir, &pid) else { return Err("nokey".into()) };
    let mut hits: Vec<TmdbHit> = Vec::new();
    for lang in [lang.as_str(), "en-US"] {
        let res = ureq::get("https://api.themoviedb.org/3/search/multi")
            .query("api_key", &key)
            .query("query", &query)
            .query("language", lang)
            .timeout(Duration::from_secs(8))
            .call()
            .ok()
            .and_then(|r| r.into_json::<Value>().ok());
        for r in res.as_ref().and_then(|v| v.get("results")?.as_array()).into_iter().flatten().take(10) {
            let Some(mt) = r.get("media_type").and_then(|v| v.as_str()).filter(|t| *t == "movie" || *t == "tv") else { continue };
            let Some(id) = r.get("id").and_then(|v| v.as_u64()) else { continue };
            let (name, orig, date) = if mt == "tv" { ("name", "original_name", "first_air_date") } else { ("title", "original_title", "release_date") };
            let names: Vec<String> = [name, orig].iter().filter_map(|k| r.get(*k).and_then(s)).collect();
            let key = format!("{mt}:{id}");
            match hits.iter_mut().find(|h| h.key == key) {
                Some(h) => {
                    for n in names {
                        if !h.names.contains(&n) {
                            h.names.push(n);
                        }
                    }
                }
                None => hits.push(TmdbHit {
                    key,
                    tmdb_id: id,
                    media_type: mt.to_owned(),
                    title: names.first().cloned().unwrap_or_default(),
                    names,
                    year: r.get(date).and_then(s).filter(|d| d.len() >= 4).map(|d| d[..4].to_owned()),
                    poster: r.get("poster_path").and_then(s).map(|p| format!("https://image.tmdb.org/t/p/w185{p}")),
                    popularity: r.get("popularity").and_then(|v| v.as_f64()).unwrap_or(0.0),
                }),
            }
        }
    }
    Ok(hits)
}

/// Filmin jenerik arası / sonrası sahnesi var mı (TMDB anahtar kelimeleri). Film başına bir kez sorulur.
#[derive(Serialize, Clone, Copy, Default)]
pub struct Stingers {
    during: bool,
    after: bool,
}

static STINGERS: Mutex<Option<std::collections::HashMap<u64, Stingers>>> = Mutex::new(None);

#[tauri::command]
pub async fn argus_stingers(movie_id: u64) -> Option<Stingers> {
    if let Some(s) = STINGERS.lock().unwrap().as_ref().and_then(|m| m.get(&movie_id).copied()) {
        return Some(s);
    }
    let found = tauri::async_runtime::spawn_blocking(move || {
        let dir = argus_dir()?;
        let pid = CACHE.lock().unwrap().as_ref().map(|c| c.snap.profile_id.clone())?;
        let key = tmdb_key(&dir, &pid)?;
        let v = ureq::get(&format!("https://api.themoviedb.org/3/movie/{movie_id}/keywords"))
            .query("api_key", &key)
            .timeout(Duration::from_secs(8))
            .call()
            .ok()?
            .into_json::<Value>()
            .ok()?;
        let names: Vec<&str> = v.get("keywords")?.as_array()?.iter().filter_map(|k| k.get("name")?.as_str()).collect();
        Some(Stingers { during: names.contains(&"duringcreditsstinger"), after: names.contains(&"aftercreditsstinger") })
    })
    .await
    .ok()
    .flatten()?;
    STINGERS.lock().unwrap().get_or_insert_with(Default::default).insert(movie_id, found);
    Some(found)
}

/// TMDB'deki içeriği Argus'a ekler (Argus'un kendi "TMDB'den ekle"si — afiş, bölümler vb. Argus doldurur).
/// Argus kapalıysa görünmez açar. Yeni kaydın kimliğini döner.
#[tauri::command]
pub async fn argus_tmdb_add(tmdb_id: u64, media_type: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || tmdb_add_blocking(tmdb_id, media_type))
        .await
        .map_err(|e| e.to_string())?
}

pub fn tmdb_add_blocking(tmdb_id: u64, media_type: String) -> Result<String, String> {
    let dir = argus_dir().ok_or("Argus bulunamadı")?;
    let (pid, board_id) = {
        let c = CACHE.lock().unwrap();
        let c = c.as_ref().ok_or("Argus henüz okunmadı")?;
        (c.snap.profile_id.clone(), c.snap.board_id.clone())
    };
    let server = Server::ensure(&dir)?;
    let res = ureq::post(&format!("{API}/api/profiles/{pid}/tmdb-add/{board_id}"))
        .timeout(Duration::from_secs(60))
        .send_json(json!({ "tmdbId": tmdb_id, "mediaType": media_type, "status": "izlenecek" }));
    drop(server);
    match res {
        Ok(r) => {
            let v: Value = r.into_json().map_err(|e| e.to_string())?;
            v.get("rowId").and_then(s).ok_or_else(|| "Argus cevap vermedi".into())
        }
        // Argus'un kendi hata mesajı ("zaten arşivinde var", "API anahtarı gir" …)
        Err(ureq::Error::Status(_, r)) => Err(r.into_json::<Value>().ok().and_then(|v| v.get("error").and_then(s)).unwrap_or_else(|| "Argus'a eklenemedi".into())),
        Err(e) => Err(e.to_string()),
    }
}

/// Argus'u kurar (eski "ARGUS Kur.bat"ın yaptığı, betiksiz): Git yoksa sorup winget ile kurar,
/// Argus'u masaüstüne indirir (git clone görünür bir pencerede), kısayol ekler, ilk kez açar.
/// Sorular ve hatalar Windows ileti kutusuyla; iş arka planda sürer, komut hemen döner.
#[tauri::command]
pub fn argus_install() -> Result<(), String> {
    if argus_dir().is_some() {
        return Err("Argus zaten kurulu".into());
    }
    #[cfg(windows)]
    {
        std::thread::Builder::new().name("nook-argus-install".into()).spawn(install::run).map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("yalnızca Windows".into())
}

#[cfg(windows)]
mod install {
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    /// Komutun çıktısı kullanıcıya görünsün (git/winget kendi pencerelerinde ilerler)
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    const GIT_PAGE: &str = "https://git-scm.com/download/win";
    const REPO: &str = "https://github.com/lukosovian/argus.git";

    /// Windows'un dili Türkçe değilse iletiler İngilizce
    fn english() -> bool {
        use winreg::enums::HKEY_CURRENT_USER;
        let loc = winreg::RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Control Panel\International")
            .and_then(|k| k.get_value::<String, _>("LocaleName"))
            .unwrap_or_default();
        !loc.to_ascii_lowercase().starts_with("tr")
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    /// İleti kutusu; `ask` ise Evet/Hayır sorar ve Evet'e true döner
    fn message(en: bool, text: &str, ask: bool) -> bool {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO};
        let title = wide(if en { "ARGUS Setup" } else { "ARGUS Kurulum" });
        let flags = MB_TOPMOST | MB_SETFOREGROUND | if ask { MB_YESNO | MB_ICONQUESTION } else { MB_OK | MB_ICONINFORMATION };
        unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), title.as_ptr(), flags) == IDYES }
    }

    /// PATH'te (ya da bilinen kurulum yerlerinde) bulunan program
    fn find(name: &str, extra: &[PathBuf]) -> Option<PathBuf> {
        let path = std::env::var_os("PATH").unwrap_or_default();
        std::env::split_paths(&path).map(|d| d.join(name)).chain(extra.iter().cloned()).find(|p| p.symlink_metadata().is_ok())
    }

    fn git() -> Option<PathBuf> {
        // Git yeni kurulduysa Nook'un PATH'i eskidir: bilinen yerlere de bak
        let mut extra = Vec::new();
        for var in ["ProgramFiles", "ProgramW6432"] {
            if let Some(pf) = std::env::var_os(var) {
                extra.push(PathBuf::from(pf).join(r"Git\cmd\git.exe"));
            }
        }
        if let Some(la) = std::env::var_os("LOCALAPPDATA") {
            extra.push(PathBuf::from(la).join(r"Programs\Git\cmd\git.exe"));
        }
        find("git.exe", &extra)
    }

    fn winget() -> Option<PathBuf> {
        let extra: Vec<PathBuf> = std::env::var_os("LOCALAPPDATA").map(|la| PathBuf::from(la).join(r"Microsoft\WindowsApps\winget.exe")).into_iter().collect();
        find("winget.exe", &extra)
    }

    fn open_page() {
        let _ = crate::shell::open_path_now(GIT_PAGE.into());
    }

    /// Görünür pencerede çalıştırır, bitmesini bekler; başarılı mı
    fn visible(exe: &Path, args: &[&str]) -> bool {
        Command::new(exe).args(args).creation_flags(CREATE_NEW_CONSOLE).status().is_ok_and(|s| s.success())
    }

    pub fn run() {
        let en = english();
        let Some(home) = super::home() else { return };
        let target = home.join("Desktop").join("ARGUS");
        if target.exists() {
            let text = if en {
                format!("ARGUS already seems to be installed in the \"{}\" folder.\nTo open/update it, double-click the ARGUS shortcut on your desktop.", target.display())
            } else {
                format!("ARGUS zaten \"{}\" klasöründe kurulu görünüyor.\nAçmak/güncellemek için masaüstündeki ARGUS kısayoluna çift tıkla.", target.display())
            };
            message(en, &text, false);
            return;
        }

        // 1) Git bu bilgisayarda kurulu mu?
        let git = match git() {
            Some(g) => g,
            None => {
                let Some(winget) = winget() else {
                    open_page();
                    let text = if en {
                        "To download ARGUS, a program called \"Git\" is needed first, and this computer has no automatic install tool.\n\n1. On the page that just opened, click \"64-bit Git for Windows Setup\"\n2. Run the downloaded file and click \"Next\" through all the steps\n3. Then press \"Install Argus\" on the Argus card in Nook's Modules again"
                    } else {
                        "ARGUS'u indirmek için önce \"Git\" adlı bir program gerekiyor; bu bilgisayarda otomatik kurulum aracı da yok.\n\n1. Açılan sayfada \"64-bit Git for Windows Setup\" bağlantısına tıkla\n2. İnen dosyayı çalıştır, hepsine \"Next\" diyerek geç\n3. Sonra Nook'ta Modüller › Argus kartındaki \"Argus'u kur\" düğmesine tekrar bas"
                    };
                    message(en, text, false);
                    return;
                };
                let text = if en {
                    "To download ARGUS, a program called \"Git\" is needed first, and it wasn't found on this computer.\n\nShall I install Git automatically now? A Windows User Account Control window may open; if it does, choose \"Yes\"."
                } else {
                    "ARGUS'u indirmek için önce \"Git\" adlı bir program gerekiyor, bu bilgisayarda bulunamadı.\n\nGit'i şimdi otomatik kurayım mı? Windows Kullanıcı Hesabı Denetimi penceresi açılabilir, çıkarsa \"Evet\" de."
                };
                if !message(en, text, true) {
                    let text = if en {
                        format!("OK, nothing was installed. After installing Git from {GIT_PAGE}, press \"Install Argus\" on the Argus card in Nook's Modules again.")
                    } else {
                        format!("Tamam, bir şey kurulmadı. Git'i {GIT_PAGE} adresinden kurduktan sonra Nook'ta Modüller › Argus kartındaki \"Argus'u kur\" düğmesine tekrar bas.")
                    };
                    message(en, &text, false);
                    return;
                }
                let ok = visible(&winget, &["install", "--id", "Git.Git", "-e", "--source", "winget", "--silent", "--accept-package-agreements", "--accept-source-agreements"]);
                match git().filter(|_| ok) {
                    Some(g) => g,
                    None => {
                        open_page();
                        let text = if en {
                            "Automatic install failed. Continue from the page that just opened to install Git by hand; when it's done, press \"Install Argus\" on the Argus card in Nook's Modules again."
                        } else {
                            "Otomatik kurulum başarısız oldu. Git'i elle kurmak için açılan sayfadan devam et; kurulum bitince Nook'ta Modüller › Argus kartındaki \"Argus'u kur\" düğmesine tekrar bas."
                        };
                        message(en, text, false);
                        return;
                    }
                }
            }
        };

        // 2) ARGUS'u indir
        if !visible(&git, &["clone", REPO, &target.to_string_lossy()]) {
            let text = if en {
                "Something went wrong while downloading ARGUS - it's usually an internet connection problem. Once it's fixed, press \"Install Argus\" on the Argus card in Nook's Modules again."
            } else {
                "ARGUS indirilirken bir sorun oldu - genelde internet bağlantısı sorunudur. Düzelince Nook'ta Modüller › Argus kartındaki \"Argus'u kur\" düğmesine tekrar bas."
            };
            message(en, text, false);
            return;
        }

        // 3) Masaüstü kısayolu ve ilk açılış (ilk seferde gerekli dosyalar da iner, birkaç dakika sürebilir)
        let exe = target.join("ARGUS.exe");
        if exe.exists() {
            if let Some(desktop) = super::desktops().into_iter().find(|d| d.is_dir()) {
                let _ = shortcut(&desktop.join("ARGUS.lnk"), &exe, &target);
            }
            let _ = crate::shell::open_path_now(exe.to_string_lossy().into_owned());
        } else {
            let _ = crate::shell::open_path_now(target.to_string_lossy().into_owned());
        }
    }

    /// Kısayol: ARGUS.exe (terminal açmadan logolu açılış penceresi); varsa dokunulmaz
    fn shortcut(lnk: &Path, exe: &Path, dir: &Path) -> windows::core::Result<()> {
        use windows::core::{Interface, HSTRING};
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
        use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
        if lnk.exists() {
            return Ok(());
        }
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&HSTRING::from(exe.as_os_str()))?;
            link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str()))?;
            link.SetIconLocation(&HSTRING::from(exe.as_os_str()), 0)?;
            link.SetDescription(&HSTRING::from("ARGUS"))?;
            link.cast::<IPersistFile>()?.Save(&HSTRING::from(lnk.as_os_str()), true)
        }
    }
}

/// Argus uygulamasını açar (zaten açıksa false döner).
#[tauri::command(async)]
pub fn argus_open() -> Result<bool, String> {
    let dir = argus_dir().ok_or("Argus bulunamadı")?;
    if server_up() {
        return Ok(false);
    }
    crate::shell::open_path_now(dir.join("ARGUS.exe").to_string_lossy().into_owned())?;
    Ok(true)
}







/// İzlenen dizi/film kartı: adanın sağında ayrı, tıklanamaz küçük pencere.
/// `x`, `y`: çağıran ada penceresine göre mantıksal konum.
pub const CARD: &str = "argus-card";
pub const CARD_W: f64 = 380.0;
pub const CARD_H: f64 = 290.0;

/// Kartın adadan taraf: kendi tarafına sığmazsa öbür tarafa geçer; iki kart aynı taraftaysa yan yana
/// dizilir (Argus adaya yakın, ses kartı onun ötesinde). Kullanıcı "nook'u ekranın soluna/sağına
/// taşıyınca Argus kartı ekrandan taşıyor, ses kartı da görünmüyor" dedi.
/// Konumlar ada penceresine göre mantıksal px; kartın pencere içi boşlukları dahil genişlikler:
const ARGUS_SPAN: f64 = 372.0;
const SOUND_SPAN: f64 = SOUND_W;

#[derive(Clone, Copy, Default)]
struct CardSlot {
    visible: bool,
    /// Bu kartın sağdaki yerinin başı (adanın sağ kenarı + boşluk)
    right_x: f64,
    /// Soldaki yerin sonu (adanın sol kenarı − boşluk)
    left_end: f64,
    y: f64,
    /// Son yerleştirildiği pencere x'i ve tarafı
    x: f64,
    right: bool,
}

/// 0: Argus kartı, 1: ses kartı
static SLOTS: std::sync::Mutex<[CardSlot; 2]> = std::sync::Mutex::new([CardSlot { visible: false, right_x: 0.0, left_end: 0.0, y: 0.0, x: 0.0, right: false }; 2]);

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct CardPlace {
    /// Kart penceresinin x'i (ada penceresine göre, mantıksal)
    x: f64,
    /// Adanın sağında mı
    right: bool,
}

/// Adanın ekranının sınırları, ada penceresine göre mantıksal px (sol, sağ)
fn screen_span(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let (Ok(pos), Ok(scale), Ok(Some(mon))) = (window.outer_position(), window.scale_factor(), window.current_monitor()) else { return None };
    let k = scale * crate::window::zoom();
    let left = (mon.position().x - pos.x) as f64 / k;
    let right = (mon.position().x + mon.size().width as i32 - pos.x) as f64 / k;
    Some((left, right))
}

/// Görünür kartları yerleştirir: önce Argus (sağı sever), sonra ses (solu sever)
fn layout(window: &tauri::WebviewWindow, slots: &mut [CardSlot; 2]) {
    let (lo, hi) = screen_span(window).unwrap_or((f64::MIN, f64::MAX));
    layout_in(lo, hi, slots);
}

/// `lo`, `hi`: ekranın solu ve sağı (ada penceresine göre)
fn layout_in(lo: f64, hi: f64, slots: &mut [CardSlot; 2]) {
    let Some(base) = slots.iter().find(|s| s.visible).copied() else { return };
    let (mut rc, mut lc) = (base.right_x, base.left_end);
    for (i, span, prefer_right) in [(0usize, ARGUS_SPAN, true), (1, SOUND_SPAN, false)] {
        if !slots[i].visible {
            continue;
        }
        let fits_r = rc + span <= hi + 1.0;
        let fits_l = lc - span >= lo - 1.0;
        let right = if prefer_right { fits_r || !fits_l } else { !fits_l && fits_r };
        let x = if right {
            let x = rc;
            rc += span;
            // Hiçbir yana sığmıyorsa en azından ekranın içinde kalsın
            if !fits_r && !fits_l { x.min(hi - span) } else { x }
        } else {
            lc -= span;
            if !fits_r && !fits_l { lc.max(lo) } else { lc }
        };
        slots[i].x = x;
        slots[i].right = right;
    }
}

/// Yerleşimi uygula; ses kartı yer değiştirdiyse sayfalara haber ver
fn apply(window: &tauri::WebviewWindow, slots: &[CardSlot; 2], before: &[CardSlot; 2]) {
    use tauri::Emitter;
    for (i, label, w, h, interactive) in [(0usize, CARD, CARD_W, CARD_H, false), (1, SOUND, SOUND_W, SOUND_H, true)] {
        let s = slots[i];
        if !s.visible {
            continue;
        }
        if let Err(e) = card_inner(window, label, w, h, interactive, true, s.x, s.y) {
            crate::log::write("warn", &format!("{label}: {e}"));
        }
    }
    let (s, b) = (slots[1], before[1]);
    if s.visible && b.visible && (s.x != b.x || s.right != b.right) {
        let app = window.app_handle();
        let place = CardPlace { x: s.x, right: s.right };
        let _ = app.emit_to(window.label(), "nook://sound-at", place);
        if s.right != b.right {
            let _ = app.emit_to(SOUND, "nook://sound-side", s.right);
        }
    }
}

fn update(window: &tauri::WebviewWindow, i: usize, show: bool, right_x: f64, left_end: f64, y: f64) -> CardPlace {
    let mut slots = SLOTS.lock().unwrap();
    let before = *slots;
    slots[i] = CardSlot { visible: show, right_x, left_end, y, ..slots[i] };
    layout(window, &mut slots);
    apply(window, &slots, &before);
    if before[i].visible && !show {
        retire_later(window.app_handle().clone(), i);
    }
    CardPlace { x: slots[i].x, right: slots[i].right }
}

/// Kart kapandıktan sonra bu kadar süre açılmazsa penceresi (ayrı bir WebView, ~55 MB) kapatılır;
/// sonraki açılışta card_inner ilk seferdeki gibi (görünür, odaksız) yeniden oluşturur.
const CARD_KEEP: std::time::Duration = std::time::Duration::from_secs(180);
/// Her kapanışta artar: eski bekleyiş, arada kart açılıp yeniden kapandıysa pencereye dokunmaz
static CARD_IDLE: [std::sync::atomic::AtomicU64; 2] = [std::sync::atomic::AtomicU64::new(0), std::sync::atomic::AtomicU64::new(0)];

fn retire_later(app: tauri::AppHandle, i: usize) {
    use std::sync::atomic::Ordering;
    let mine = CARD_IDLE[i].fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(CARD_KEEP);
        // Kilit tutulurken kapatılır: aynı anda gelen "göster" kapanmakta olan pencereyi yerleştirmeye kalkmasın
        let slots = SLOTS.lock().unwrap();
        if slots[i].visible || CARD_IDLE[i].load(Ordering::SeqCst) != mine {
            return;
        }
        if let Some(w) = app.get_webview_window([CARD, SOUND][i]) {
            let _ = w.destroy();
        }
    });
}

/// İzlenen dizi/film kartı: adanın yanında ayrı, tıklanamaz küçük pencere.
/// `x`: sağdaki yeri, `left_end`: soldaki yerin sonu (ada penceresine göre mantıksal).
/// Pencere oluşturduğu için async olmalı: senkron komutta Windows'ta kilitlenir (wry#583).
#[tauri::command]
pub async fn argus_card(window: tauri::WebviewWindow, show: bool, x: f64, y: f64, left_end: f64) -> Result<CardPlace, String> {
    Ok(update(&window, 0, show, x, left_end, y))
}

/// Adanın solundaki ses kartı: Argus kartı gibi ayrı pencere ama tıklanabilir — tracker kendi
/// sınırları içinde tıklama-geçirgenliğini kapatır (bkz. SoundCard.tsx).
pub const SOUND: &str = "sound-card";
pub const SOUND_W: f64 = 300.0;
pub const SOUND_H: f64 = 300.0;

/// Ses kartı: `x` soldaki pencere yeri, `alt_x` sağdaki. Nereye konduğunu döner.
#[tauri::command]
pub async fn side_card(window: tauri::WebviewWindow, show: bool, x: f64, y: f64, alt_x: f64) -> Result<CardPlace, String> {
    Ok(update(&window, 1, show, alt_x, x + SOUND_W, y))
}

/// Ada taşınırken (sürükleme) görünür kartlar onunla birlikte gider
pub fn follow_sound(window: &tauri::WebviewWindow) {
    let mut slots = SLOTS.lock().unwrap();
    if !slots.iter().any(|s| s.visible) {
        return;
    }
    let before = *slots;
    layout(window, &mut slots);
    apply(window, &slots, &before);
}

fn card_inner(window: &tauri::WebviewWindow, label: &str, w: f64, h: f64, interactive: bool, show: bool, x: f64, y: f64) -> Result<(), String> {
    let app = window.app_handle();
    // Pencere hiç gizlenip yeniden gösterilmez (show() odağı çalıp tam ekran oyunu alta atabilir);
    // kart içeriği kendi animasyonuyla kaybolur, şeffaf ve tıklanamaz pencere yerinde kalır.
    // Uzun süre açılmazsa pencere tümüyle kapatılır (bkz. retire_later) ve aşağıda yeniden oluşturulur.
    if !show {
        return Ok(());
    }
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let k = scale * crate::window::zoom();
    let at = tauri::PhysicalPosition::new(pos.x + (x * k).round() as i32, pos.y + (y * k).round() as i32);
    let card = match app.get_webview_window(label) {
        Some(c) => c,
        None => {
            // Görünür oluşturulmalı (gizli oluşturulan WebView2 içeriği geç/eksik açabiliyor); doğrudan yerinde
            let c = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
                .position(at.x as f64 / scale, at.y as f64 / scale)
                .title("Nook")
                .inner_size(w * crate::window::zoom(), h * crate::window::zoom())
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .decorations(false)
                .transparent(true)
                .shadow(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .visible(true)
                .build()
                .map_err(|e| e.to_string())?;
            c.set_ignore_cursor_events(true).map_err(|e| e.to_string())?;
            crate::window::clear_background(&c);
            crate::window::apply_zoom(&c);
            if interactive {
                // Tracker imleç kartın üstündeyken tıklanabilir yapar (sınırları sayfa bildirir)
                app.state::<std::sync::Arc<crate::state::Shared>>().register(&c);
            }
            c
        }
    };
    card.set_position(at).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod card_tests {
    use super::*;

    /// Ada penceresi 600 px, ada 520 px (ekranın neresinde olduğu `lo`/`hi` ile)
    fn run(lo: f64, hi: f64, argus: bool, sound: bool) -> [CardSlot; 2] {
        let s = CardSlot { right_x: 570.0, left_end: 30.0, ..Default::default() };
        let mut slots = [CardSlot { visible: argus, ..s }, CardSlot { visible: sound, ..s }];
        layout_in(lo, hi, &mut slots);
        slots
    }

    #[test]
    fn middle_sides() {
        let s = run(-1000.0, 1600.0, true, true);
        assert!(s[0].right && s[0].x == 570.0);
        assert!(!s[1].right && s[1].x == 30.0 - SOUND_SPAN);
    }

    #[test]
    fn far_left_sound_beyond_argus() {
        let s = run(0.0, 1900.0, true, true);
        assert!(s[0].right && s[0].x == 570.0);
        assert!(s[1].right && s[1].x == 570.0 + ARGUS_SPAN);
        // Argus yoksa ses kartı adanın hemen sağında
        let s = run(0.0, 1900.0, false, true);
        assert!(s[1].right && s[1].x == 570.0);
    }

    #[test]
    fn far_right_argus_goes_left() {
        let s = run(-1300.0, 600.0, true, true);
        assert!(!s[0].right && s[0].x == 30.0 - ARGUS_SPAN);
        assert!(!s[1].right && s[1].x == 30.0 - ARGUS_SPAN - SOUND_SPAN);
    }
}


// ---------------------------------------------------------------- Telefon (Nook Mobil)

/// Telefon için görünmez açılan Argus sunucusu ve son kullanım anı: son istekten bu kadar sonra kapanır
static PHONE_SERVER: Mutex<Option<(Server, Instant)>> = Mutex::new(None);
const PHONE_IDLE: Duration = Duration::from_secs(180);

/// Telefondan bir Argus işi gelince: Argus kapalıysa sunucusunu görünmez açar (ya da açık tutma süresini
/// uzatır). Son telefon isteğinden PHONE_IDLE sonra kapanır; kullanıcının kendi açtığı Argus'a dokunulmaz.
pub fn phone_keepalive() -> Result<(), String> {
    let dir = argus_dir().ok_or("Bu bilgisayarda Argus bulunamadı")?;
    {
        let mut keep = PHONE_SERVER.lock().unwrap();
        match keep.as_mut() {
            Some((_, last)) => *last = Instant::now(),
            None => {
                let server = Server::ensure(&dir)?;
                // Argus zaten açıksa (kullanıcı açmış) kapatacak bir şey yok
                if server.0.is_some() {
                    *keep = Some((server, Instant::now()));
                    std::thread::spawn(|| loop {
                        std::thread::sleep(Duration::from_secs(20));
                        let mut keep = PHONE_SERVER.lock().unwrap();
                        if keep.as_ref().is_some_and(|(_, last)| last.elapsed() > PHONE_IDLE) {
                            *keep = None; // Drop → sunucu kapanır
                            return;
                        }
                    });
                }
            }
        }
    }
    Ok(())
}

/// Telefondan gelen Argus isteğini (yalnızca /api/… ve /medya/…) Argus'un yerel sunucusuna aynen iletir.
/// Argus kapalıysa sunucusu görünmez açılır; art arda gelen istekler için birkaç dakika açık tutulur.
/// Dönüş: (durum kodu, içerik türü, gövde)
pub fn phone_proxy(method: &str, path: &str, body: &[u8]) -> Result<(u16, String, Vec<u8>), String> {
    use std::io::Read;
    if !(path.starts_with("/api/") || path.starts_with("/medya/")) || path.contains("..") {
        return Err("izin verilmeyen Argus yolu".into());
    }
    phone_keepalive()?;
    let req = ureq::request(method, &format!("{API}{path}")).timeout(Duration::from_secs(60));
    let res = if body.is_empty() { req.call() } else { req.set("Content-Type", "application/json").send_bytes(body) };
    let res = match res {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(e) => return Err(format!("Argus cevap vermedi: {e}")),
    };
    let status = res.status();
    let ctype = res.header("Content-Type").unwrap_or("application/octet-stream").to_owned();
    let mut out = Vec::new();
    res.into_reader().take(30 * 1024 * 1024).read_to_end(&mut out).map_err(|e| e.to_string())?;
    Ok((status, ctype, out))
}

/// Bir dizinin bölümleri (sezonlar, ad, yayın günü) ve hangilerinin izlendiği (telefondaki bölüm listesi için).
/// Argus'un dosyalarından okunur; Argus'un açık olması gerekmez.
pub fn episodes_for(row_id: &str) -> Result<Value, String> {
    let dir = argus_dir().ok_or("Argus bulunamadı")?;
    let pid = CACHE.lock().unwrap().as_ref().ok_or("Argus henüz okunmadı")?.snap.profile_id.clone();
    let pdir = dir.join("data").join("profiles").join(&pid);
    let seasons = read_json(&pdir.join("episodes.json")).and_then(|v| v.get(row_id).cloned()).unwrap_or(Value::Array(Vec::new()));
    let watched = read_json(&pdir.join("watched.json")).and_then(|v| v.get(row_id).cloned()).unwrap_or(Value::Object(Map::new()));
    // İzlenmiş bölüm anahtarları ("1-3"): tarih listesi boş olmayanlar
    let seen: Vec<String> = watched
        .as_object()
        .map(|m| m.iter().filter(|(_, v)| v.as_array().is_some_and(|a| !a.is_empty())).map(|(k, _)| k.clone()).collect())
        .unwrap_or_default();
    let seasons: Vec<Value> = seasons
        .as_array()
        .map(|a| {
            a.iter()
                .map(|s| {
                    let eps: Vec<Value> = s
                        .get("episodes")
                        .and_then(|e| e.as_array())
                        .map(|e| {
                            e.iter()
                                .map(|ep| json!({ "episode": ep.get("episodeNumber"), "name": ep.get("name"), "airDate": ep.get("airDate") }))
                                .collect()
                        })
                        .unwrap_or_default();
                    json!({ "season": s.get("seasonNumber"), "name": s.get("name"), "episodes": eps })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({ "seasons": seasons, "seen": seen }))
}

/// Birden çok bölümü tek seferde izlendi yapar (`add`, bugünün tarihiyle) ya da işaretini kaldırır (`remove`).
/// Argus'un kendi sunucusundan geçer: bütün bölümler bitince "İzlendi" yapma gibi kurallar çalışır.
pub fn set_episodes_blocking(row_id: &str, add: &[(u32, u32)], remove: &[(u32, u32)], today: &str) -> Result<MarkResult, String> {
    let dir = argus_dir().ok_or("Argus bulunamadı")?;
    let pid = CACHE.lock().unwrap().as_ref().ok_or("Argus henüz okunmadı")?.snap.profile_id.clone();
    let server = Server::ensure(&dir)?;
    let booted = server.0.is_some();
    let all = get_json(&format!("/api/profiles/{pid}/watched"))?;
    let mut row: Map<String, Value> = all.get(row_id).and_then(|v| v.as_object().cloned()).unwrap_or_default();
    for (s, e) in remove {
        row.remove(&format!("{s}-{e}"));
    }
    for (s, e) in add {
        let key = format!("{s}-{e}");
        let mut dates: Vec<Value> = row.get(&key).and_then(|v| v.as_array().cloned()).unwrap_or_default();
        if !dates.iter().any(|d| d.as_str() == Some(today)) {
            dates.push(Value::String(today.to_owned()));
        }
        row.insert(key, Value::Array(dates));
    }
    let res = put_json(&format!("/api/profiles/{pid}/watched/{row_id}"), Value::Object(row))?;
    drop(server);
    Ok(MarkResult { completed: res.get("autoWatched").is_some_and(|v| !v.is_null()), booted })
}
