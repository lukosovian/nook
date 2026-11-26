//! Nook Mobil köprüsü: telefondaki Nook uygulaması PC'ye buradan bağlanır.
//!
//! Ayarlar › Telefon'dan açılınca 0.0.0.0:47391'de küçük bir HTTP sunucusu çalışır. Telefon ilk açılışta
//! QR kodu okuyarak ortak gizli anahtarı alır; sonraki her istek bu anahtarla imzalanır:
//!   x-nook-ts:  unix milisaniye
//!   x-nook-sig: hex(HMAC-SHA256(anahtar, "{ts}\n{METHOD}\n{yol}\n" + gövde))
//!   x-nook-sig-head: hex(HMAC-SHA256(anahtar, "head\n{ts}\n{METHOD}\n{yol}\n{gövde uzunluğu}"))
//! Başlık imzası gövde okunmadan doğrulanır: anahtarı bilmeyen gövde gönderemez. Eski telefon sürümleri
//! göndermez; bir kez başlık imzalı istek gelince (telefon güncellendi) bu eşleşmede artık şart olur.
//! İki dakikadan eski ya da daha önce görülmüş imzalar reddedilir. Yalnızca yerel ağ (10/8, 172.16/12,
//! 192.168/16) ve Tailscale (100.64/10) adreslerinden gelen bağlantılar kabul edilir.
//! Ayar dosyası: %LOCALAPPDATA%\Nook\remote.json ({ enabled, secretProtected, control, headSig });
//! anahtar Windows'un DPAPI'siyle bu kullanıcıya şifreli saklanır (eski düz metin anahtar açılışta şifrelenir)

use std::collections::VecDeque;
use std::io::Write;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use tauri::AppHandle;
use tiny_http::{Header, Method, Request, Response, Server};

pub const PORT: u16 = 47391;
const MAX_SKEW_MS: i64 = 120_000;
const MAX_BODY: usize = 8 * 1024 * 1024;
/// Telefondan PC'ye gönderilen dosya (fotoğraf, video, belge)
const MAX_FILE: usize = 200 * 1024 * 1024;

#[derive(Clone, Default, Serialize, Deserialize)]
struct Config {
    enabled: bool,
    /// base64url, 32 bayt. Dosyada yalnızca DPAPI kullanılamazsa düz metin durur (eski sürümlerde hep öyleydi)
    #[serde(default, skip_serializing_if = "String::is_empty")]
    secret: String,
    /// DPAPI ile şifrelenmiş anahtar (base64)
    #[serde(default, rename = "secretProtected", skip_serializing_if = "String::is_empty")]
    protected: String,
    /// Telefondan uzaktan kontrol (ekranı görme, fare ve klavye); ayrıca açılır
    #[serde(default)]
    control: bool,
    /// Telefon başlık imzası gönderiyor (güncel sürüm): imzasız başlıklı istek artık kabul edilmez
    #[serde(default, rename = "headSig")]
    head_sig: bool,
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None);
static SERVER: Mutex<Option<Arc<Server>>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);
/// Köprünün kaçıncı açılışı: kapatılıp hemen yeniden açılınca eski dinleyici yenisini "kapandı" saymasın
static GENERATION: AtomicUsize = AtomicUsize::new(0);
/// Şu an işlenen istek sayısı ve sınırı; büyük dosya yüklemesi aynı anda yalnızca bir tane
static INFLIGHT: AtomicUsize = AtomicUsize::new(0);
const MAX_INFLIGHT: usize = 12;
/// Uzun-yoklamalar (bildirim yanıtları) ayrı sayılır: bekleyen yoklamalar diğer istekleri tıkamasın
static POLLS: AtomicUsize = AtomicUsize::new(0);
const MAX_POLLS: usize = 4;
static UPLOADING: AtomicBool = AtomicBool::new(false);
/// Bağlantıda bu kadar süre hiç veri gelmezse okuma kesilir (başlık da gövde de)
const READ_TIMEOUT_MS: u32 = 30_000;
static APP: Mutex<Option<AppHandle>> = Mutex::new(None);
/// PC'deki Nook'un rengi, adı, görünümü ve seçili Argus profili (ön yüz her değişince gönderir)
static PROFILE: Mutex<Value> = Mutex::new(Value::Null);
/// Ön yüzün aynası: pano geçmişi ve not sekmeleri (ön yüz değiştikçe gönderir; telefon buradan okur)
static MIRROR: Mutex<Value> = Mutex::new(Value::Null);
/// Yama notları (yalnızca metin; ön yüz açılışta bir kez gönderir)
static PATCH_NOTES: Mutex<Value> = Mutex::new(Value::Null);
/// Son iki dakikada görülen imzalar (aynı isteğin tekrar gönderilmesine karşı)
static SEEN: Mutex<VecDeque<(i64, String)>> = Mutex::new(VecDeque::new());
/// Telefonun en son istek attığı an (milisaniye)
static LAST_SEEN: Mutex<Option<u64>> = Mutex::new(None);
/// Son bağlanan telefonun IP adresi
static LAST_CLIENT_IP: Mutex<Option<String>> = Mutex::new(None);

fn touch_client(ip: Option<String>) {
    if let Ok(mut g) = LAST_SEEN.lock() {
        *g = Some(now_ms() as u64);
    }
    if let Some(ip) = ip {
        if let Ok(mut g) = LAST_CLIENT_IP.lock() {
            *g = Some(ip);
        }
    }
}
/// Telefondan ekran kapatıldıysa ne zaman (o andan beri klavye/fare kullanılmadıysa ekran hâlâ kapalı)
static SCREEN_OFF_AT: Mutex<Option<std::time::Instant>> = Mutex::new(None);
/// Telefondan ev ağı (Tailscale değil) üzerinden gelen son istek: uzun aradan sonraki ilki "eve geldi"
static LAST_LAN: Mutex<Option<std::time::Instant>> = Mutex::new(None);
/// Uzun aradan sonra telefonun ev ağından ilk görüldüğü an; Wi-Fi'ye bağlandım haberi gelince "eve geldi"
static CAME_BACK: Mutex<Option<std::time::Instant>> = Mutex::new(None);
/// PC'den telefona gönderilmeyi bekleyen bildirim yanıtları (RemoteInput: WhatsApp, Telegram, Mesajlar…).
/// Her birinin artan sırası (seq) var: telefon aldıklarını bir sonraki yoklamada ?after= ile onaylar, ancak
/// o zaman silinir (yanıt yolda kaybolmasın)
static REPLIES: (Mutex<Vec<Value>>, Condvar) = (Mutex::new(Vec::new()), Condvar::new());
/// Son verilen sıra; PC yeniden açılınca saatten devam eder, telefonun eski onayı yenileri yutmasın
static REPLY_SEQ: AtomicU64 = AtomicU64::new(0);
/// Telefon bu kadar sürede almadığı yanıt düşer, ada "gönderilemedi" der
const REPLY_EXPIRE: Duration = Duration::from_secs(3 * 60);
/// Telefon bu kadar süre ev ağından hiç bağlanmadıysa dışarıda sayılır
const AWAY_AFTER: Duration = Duration::from_secs(20 * 60);
/// PC'den telefona haberler (Claude onayı, pano, telefonu bul, müzik): telefon yoklarken ?push=claude,clip,…
/// ile hangilerini istediğini söyler. Yalnızca son PUSH_FRESH içinde istenen tür kuyruğa girer (eski telefon
/// hiç istemez: kuyruk dolup bildirim yanıtlarını itmesin)
static PUSH_WANT: Mutex<Vec<(String, std::time::Instant)>> = Mutex::new(Vec::new());
const PUSH_FRESH: Duration = Duration::from_secs(90);
/// Telefonun almadığı haber bundan sonra düşer (geç gelen "telefonu bul" sonradan çalmasın)
const PUSH_TTL_MS: i64 = 2 * 60_000;
/// Telefonun pili: (yüzde, şarjda mı, ms) — yoklamada ?bat=&chg= ile gelir
static PHONE_BATTERY: Mutex<Option<(u8, bool, i64)>> = Mutex::new(None);
/// Telefon müziği istiyorken çalışan izleyici
static MEDIA_WATCH: AtomicBool = AtomicBool::new(false);

fn config_path() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Nook").join("remote.json"))
}

fn new_secret() -> String {
    let mut buf = [0u8; 32];
    getrandom::getrandom(&mut buf).expect("rastgele sayı üretilemedi");
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buf)
}

fn load() -> Config {
    let mut guard = CONFIG.lock().unwrap();
    if let Some(c) = guard.as_ref() {
        return c.clone();
    }
    let mut cfg: Config = config_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    // Eski sürümün düz metin anahtarı: eşleşme bozulmadan şifreli olarak yeniden yazılır
    let plain = !cfg.secret.is_empty();
    if !cfg.protected.is_empty() {
        let b64 = base64::engine::general_purpose::STANDARD;
        // Çözülemezse (başka kullanıcı / bilgisayar) yeni anahtar: telefon kodu yeniden okutur
        cfg.secret = b64.decode(&cfg.protected).ok().and_then(|b| dpapi::unprotect(&b)).and_then(|b| String::from_utf8(b).ok()).unwrap_or_default();
        cfg.protected.clear();
    }
    if cfg.secret.is_empty() {
        cfg.secret = new_secret();
        cfg.head_sig = false;
        save_locked(&cfg);
    } else if plain {
        save_locked(&cfg);
    }
    *guard = Some(cfg.clone());
    cfg
}

fn save_locked(cfg: &Config) {
    let Some(p) = config_path() else { return };
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let mut out = cfg.clone();
    if let Some(enc) = dpapi::protect(cfg.secret.as_bytes()) {
        out.protected = base64::engine::general_purpose::STANDARD.encode(enc);
        out.secret.clear();
    }
    if let Ok(s) = serde_json::to_string_pretty(&out) {
        let _ = std::fs::write(p, s);
    }
}

/// Anahtarı Windows'un DPAPI'siyle bu kullanıcıya şifreler (başka kullanıcı ya da bilgisayar çözemez)
#[cfg(windows)]
mod dpapi {
    use std::ffi::c_void;

    #[repr(C)]
    struct Blob {
        cb: u32,
        pb: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(data: *const Blob, desc: *const u16, entropy: *const Blob, reserved: *const c_void, prompt: *const c_void, flags: u32, out: *mut Blob) -> i32;
        fn CryptUnprotectData(data: *const Blob, desc: *mut *mut u16, entropy: *const Blob, reserved: *const c_void, prompt: *const c_void, flags: u32, out: *mut Blob) -> i32;
    }

    const UI_FORBIDDEN: u32 = 1;
    const ENTROPY: &[u8] = b"Nook Mobil kopru anahtari";

    fn run(input: &[u8], protect: bool) -> Option<Vec<u8>> {
        let data = Blob { cb: input.len() as u32, pb: input.as_ptr() as *mut u8 };
        let entropy = Blob { cb: ENTROPY.len() as u32, pb: ENTROPY.as_ptr() as *mut u8 };
        let mut out = Blob { cb: 0, pb: std::ptr::null_mut() };
        let ok = unsafe {
            if protect {
                CryptProtectData(&data, std::ptr::null(), &entropy, std::ptr::null(), std::ptr::null(), UI_FORBIDDEN, &mut out)
            } else {
                CryptUnprotectData(&data, std::ptr::null_mut(), &entropy, std::ptr::null(), std::ptr::null(), UI_FORBIDDEN, &mut out)
            }
        };
        if ok == 0 || out.pb.is_null() {
            return None;
        }
        let v = unsafe { std::slice::from_raw_parts(out.pb, out.cb as usize).to_vec() };
        unsafe { windows_sys::Win32::Foundation::LocalFree(out.pb.cast()) };
        Some(v)
    }

    pub fn protect(b: &[u8]) -> Option<Vec<u8>> {
        run(b, true)
    }

    pub fn unprotect(b: &[u8]) -> Option<Vec<u8>> {
        run(b, false)
    }
}

#[cfg(not(windows))]
mod dpapi {
    pub fn protect(_b: &[u8]) -> Option<Vec<u8>> {
        None
    }
    pub fn unprotect(_b: &[u8]) -> Option<Vec<u8>> {
        None
    }
}

fn store(cfg: Config) {
    save_locked(&cfg);
    *CONFIG.lock().unwrap() = Some(cfg);
}

/// Köprü açık mı (Ayarlar › Telefon)
pub fn enabled() -> bool {
    load().enabled
}

pub fn spawn(app: AppHandle) {
    *APP.lock().unwrap() = Some(app);
    if load().enabled {
        start();
    }
}

fn start() {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let gen = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let server = match listen() {
        Ok(s) => Arc::new(s),
        Err(e) => {
            crate::log::write("error", &format!("telefon köprüsü başlatılamadı: {e}"));
            RUNNING.store(false, Ordering::SeqCst);
            return;
        }
    };
    *SERVER.lock().unwrap() = Some(server.clone());
    crate::log::write("info", &format!("telefon köprüsü açık: {PORT}"));
    thread::Builder::new()
        .name("nook-remote".into())
        .spawn(move || {
            for req in server.incoming_requests() {
                // Aynı anda en fazla MAX_INFLIGHT istek (imzasız istek yağmuru belleği şişirmesin); uzun-yoklamalar ayrı
                let counter = if req.url().starts_with("/v1/notify/replies") { (&POLLS, MAX_POLLS) } else { (&INFLIGHT, MAX_INFLIGHT) };
                let (count, max) = counter;
                if count.fetch_add(1, Ordering::SeqCst) >= max {
                    count.fetch_sub(1, Ordering::SeqCst);
                    let _ = req.respond(err(503, "meşgul"));
                    continue;
                }
                // Ekran görüntüsü gibi yavaş işler diğer istekleri bekletmesin
                let spawned = thread::Builder::new().name("nook-remote-req".into()).spawn(move || {
                    handle(req);
                    count.fetch_sub(1, Ordering::SeqCst);
                });
                if spawned.is_err() {
                    count.fetch_sub(1, Ordering::SeqCst);
                }
            }
            // Bu arada köprü kapatılıp yeniden açıldıysa yeni dinleyici çalışıyor: ona dokunma
            if GENERATION.load(Ordering::SeqCst) == gen {
                RUNNING.store(false, Ordering::SeqCst);
            }
        })
        .expect("remote thread başlatılamadı");
}

/// 0.0.0.0:PORT; bağlantılarda okuma süresi sınırlı (yeni bağlantılar dinleyicinin ayarını devralır):
/// başlığı ya da gövdeyi çok yavaş gönderen bağlantı iş parçacığını süresiz tutmasın
fn listen() -> Result<Server, Box<dyn std::error::Error + Send + Sync>> {
    let listener = std::net::TcpListener::bind(("0.0.0.0", PORT))?;
    #[cfg(windows)]
    unsafe {
        use std::os::windows::io::AsRawSocket;
        use windows_sys::Win32::Networking::WinSock::{setsockopt, SOL_SOCKET, SO_RCVTIMEO};
        let ms = READ_TIMEOUT_MS;
        setsockopt(listener.as_raw_socket() as usize, SOL_SOCKET, SO_RCVTIMEO, (&ms as *const u32).cast(), 4);
    }
    Server::from_listener(listener, None)
}

fn stop() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Some(s) = SERVER.lock().unwrap().take() {
        s.unblock();
    }
    RUNNING.store(false, Ordering::SeqCst);
    crate::log::write("info", "telefon köprüsü kapandı");
}

// ---------------------------------------------------------------- İstekler

fn allowed_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback() || v4.is_private() || (o[0] == 100 && (o[1] & 0xC0) == 64)
        }
        // Tailscale IPv6 (fd7a:115c:a1e0::/48) ve yerel adresler
        IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

/// Ev ağındaki adres (Tailscale 100.64/10 ve bu bilgisayar değil)
fn home_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private(),
        IpAddr::V6(v6) => (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

/// Telefon ev ağından bağlandı: en az AWAY_AFTER boyunca gelmemişse geri dönmüş olabilir (Nook açıldıktan
/// sonraki ilk bağlantı sayılmaz; telefon zaten evdeydi). "Eve geldi" telefonun Wi-Fi haberiyle kesinleşir.
fn phone_seen_home() {
    let mut last = LAST_LAN.lock().unwrap();
    if last.is_some_and(|t| t.elapsed() >= AWAY_AFTER) {
        *CAME_BACK.lock().unwrap() = Some(std::time::Instant::now());
    }
    *last = Some(std::time::Instant::now());
}

/// Telefon olayını ön yüze (otomasyonlar) ilet
fn phone_event(event: &str) {
    if let Some(app) = APP.lock().unwrap().as_ref() {
        use tauri::Emitter;
        crate::log::write("info", &format!("telefon olayı: {event}"));
        let _ = app.emit_to(crate::window::ISLAND, "nook://phone-event", json!({ "event": event }));
    }
}

fn header(req: &Request, name: &'static str) -> Option<String> {
    req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str().to_owned())
}

fn cors(mut res: Response<std::io::Cursor<Vec<u8>>>) -> Response<std::io::Cursor<Vec<u8>>> {
    for (k, v) in [
        ("Access-Control-Allow-Origin", "*"),
        ("Access-Control-Allow-Headers", "content-type, x-nook-ts, x-nook-sig, x-nook-sig-head"),
        ("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS"),
        ("Access-Control-Expose-Headers", "x-nook-hash, x-nook-cursor, x-nook-locked"),
        ("Cache-Control", "no-store"),
    ] {
        res.add_header(Header::from_bytes(k, v).unwrap());
    }
    res
}

fn json_res(status: u16, v: Value) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut r = Response::from_data(v.to_string().into_bytes()).with_status_code(status);
    r.add_header(Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap());
    cors(r)
}

fn err(status: u16, msg: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    json_res(status, json!({ "error": msg }))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Anahtarla hazırlanmış HMAC (imza gövde okundukça parça parça hesaplanır)
fn key_mac(secret: &str) -> Result<Hmac<Sha256>, &'static str> {
    let key = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(secret).map_err(|_| "anahtar bozuk")?;
    Hmac::<Sha256>::new_from_slice(&key).map_err(|_| "anahtar bozuk")
}

/// hex(HMAC-SHA256(anahtar, "{ts}\n{METHOD}\n{yol}\n" + gövde)) — telefondaki mobile/src/lib/pc.ts ile aynı
#[cfg(test)]
fn signature(secret: &str, ts: i64, method: &str, url: &str, body: &[u8]) -> Result<String, &'static str> {
    let mut mac = key_mac(secret)?;
    mac.update(format!("{ts}\n{method}\n{url}\n").as_bytes());
    mac.update(body);
    Ok(hex(&mac.finalize().into_bytes()))
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

/// Gövdeyle birlikte hesaplanmış imza sabit sürede karşılaştırılır; aynı imza ikinci kez kabul edilmez
fn verify(sig: &str, mac: Hmac<Sha256>) -> Result<(), &'static str> {
    // Saat farkı gövde okunmadan önce precheck'te denetlendi: yavaş ağda uzun süren yükleme burada reddedilmesin
    mac.verify_slice(&unhex(sig).ok_or("imza geçersiz")?).map_err(|_| "imza geçersiz")?;
    let now = now_ms();
    let mut seen = SEEN.lock().unwrap();
    while seen.front().is_some_and(|(t, _)| now - t > MAX_SKEW_MS * 2) {
        seen.pop_front();
    }
    if seen.iter().any(|(_, s)| s == sig) {
        return Err("tekrarlanan istek");
    }
    seen.push_back((now, sig.to_owned()));
    Ok(())
}

fn handle(mut req: Request) {
    let peer = req.remote_addr().map(|a| a.ip());
    if !peer.is_some_and(allowed_peer) {
        let _ = req.respond(err(403, "yalnızca yerel ağ ve Tailscale"));
        return;
    }
    if *req.method() == Method::Options {
        let _ = req.respond(cors(Response::from_data(Vec::new()).with_status_code(204)));
        return;
    }
    // İmzasız tek uç: telefon "bu adreste Nook var mı?" diye bakar (head: başlık imzasını anlıyor)
    if req.url() == "/v1/hello" {
        let _ = req.respond(json_res(200, json!({ "nook": true, "version": env!("CARGO_PKG_VERSION"), "head": true })));
        return;
    }
    let upload = req.url().starts_with("/v1/file");
    let limit = if upload { MAX_FILE } else { MAX_BODY };
    // Gövde okunmadan önce: imza başlıkları yerinde, zaman damgası taze, başlık imzası (varsa) doğru mu
    let pre = match precheck(&req, limit) {
        Ok(p) => p,
        Err((code, e)) => {
            crate::log::write("warn", &format!("telefon isteği reddedildi ({e}): {} {}", req.method(), req.url().split('?').next().unwrap_or("")));
            let _ = req.respond(err(code, e));
            return;
        }
    };
    if upload && UPLOADING.swap(true, Ordering::SeqCst) {
        let _ = req.respond(err(503, "başka bir dosya gönderiliyor, biraz sonra yeniden dene"));
        return;
    }
    let mut mac = pre.mac;
    let mut body = Vec::new();
    // Dosya belleğe alınmaz: imzası doğrulanana kadar geçici dosyada bekler
    let mut tmp: Option<(PathBuf, std::fs::File)> = None;
    let read = if upload {
        let path = std::env::temp_dir().join(format!("nook-telefon-{}-{}.part", std::process::id(), now_ms()));
        match std::fs::File::create(&path) {
            Ok(f) => {
                let file = tmp.insert((path, f));
                read_body(&mut req, limit, pre.len, &mut mac, |c| file.1.write_all(c))
            }
            Err(_) => Err((500, "geçici dosya açılamadı")),
        }
    } else {
        read_body(&mut req, limit, pre.len, &mut mac, |c| {
            body.extend_from_slice(c);
            Ok(())
        })
    };
    let result = read.and_then(|_| verify(&pre.sig, mac).map_err(|e| (401, e)));
    if let Err((code, e)) = result {
        if let Some((path, f)) = tmp {
            drop(f);
            let _ = std::fs::remove_file(path);
        }
        if upload {
            UPLOADING.store(false, Ordering::SeqCst);
        }
        crate::log::write("warn", &format!("telefon isteği reddedildi ({e}): {} {}", req.method(), req.url().split('?').next().unwrap_or("")));
        let _ = req.respond(err(code, e));
        return;
    }
    if let Some((path, f)) = tmp {
        drop(f);
        // Dosya yerine taşınınca sıradaki gelebilir
        finish_upload(req, peer, &path);
        let _ = std::fs::remove_file(&path);
        UPLOADING.store(false, Ordering::SeqCst);
        return;
    }
    finish(req, peer, body)
}

/// Gövde okunmadan önce denetlenen imza bilgisi
struct Pre {
    sig: String,
    /// Gövde imzası için hazırlanmış HMAC ("{ts}\n{METHOD}\n{yol}\n" eklenmiş)
    mac: Hmac<Sha256>,
    /// Başlık imzasında bildirilen gövde uzunluğu (eski telefonda yok)
    len: Option<usize>,
}

/// İlk başlık imzalı istekte "telefon güncel" kaydı bir kez yazılsın
static HEAD_SIG_LOCK: Mutex<()> = Mutex::new(());

/// İmza başlıkları gövde okunmadan bakılabilecek kadarıyla doğru mu; başlık imzası varsa tam doğrulanır
fn precheck(req: &Request, limit: usize) -> Result<Pre, (u16, &'static str)> {
    let ts: i64 = header(req, "x-nook-ts").and_then(|s| s.parse().ok()).ok_or((401, "imza yok"))?;
    let sig = header(req, "x-nook-sig").ok_or((401, "imza yok"))?.to_ascii_lowercase();
    if sig.len() != 64 || !sig.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err((401, "imza geçersiz"));
    }
    if (now_ms() - ts).abs() > MAX_SKEW_MS {
        return Err((401, "saat farkı çok büyük"));
    }
    if SEEN.lock().unwrap().iter().any(|(_, s)| *s == sig) {
        return Err((401, "tekrarlanan istek"));
    }
    let cfg = load();
    let (method, url) = (req.method().as_str(), req.url());
    let len = match header(req, "x-nook-sig-head") {
        Some(head) => {
            let declared = req.body_length().unwrap_or(0);
            let mut mac = key_mac(&cfg.secret).map_err(|e| (401, e))?;
            mac.update(format!("head\n{ts}\n{method}\n{url}\n{declared}").as_bytes());
            mac.verify_slice(&unhex(&head).ok_or((401, "imza geçersiz"))?).map_err(|_| (401, "imza geçersiz"))?;
            // Telefon güncellendi: bu eşleşmede bundan sonra başlık imzası şart
            if !cfg.head_sig {
                let _guard = HEAD_SIG_LOCK.lock().unwrap();
                let mut c = load();
                if !c.head_sig {
                    c.head_sig = true;
                    store(c);
                }
            }
            Some(declared)
        }
        None if cfg.head_sig => return Err((401, "başlık imzası yok")),
        None => None,
    };
    if req.body_length().is_some_and(|n| n > limit) {
        return Err((413, "istek çok büyük"));
    }
    let mut mac = key_mac(&cfg.secret).map_err(|e| (401, e))?;
    mac.update(format!("{ts}\n{method}\n{url}\n").as_bytes());
    Ok(Pre { sig, mac, len })
}

/// Gövdeyi parça parça okur (imza okundukça hesaplanır). Hiç veri gelmeyen bağlantıyı soketin okuma süresi,
/// damla damla gelen gövdeyi toplam süre keser; bildirilen uzunluktan farklı gövde reddedilir.
fn read_body(req: &mut Request, limit: usize, declared: Option<usize>, mac: &mut Hmac<Sha256>, mut sink: impl FnMut(&[u8]) -> std::io::Result<()>) -> Result<usize, (u16, &'static str)> {
    let cap = declared.map_or(limit, |d| d.min(limit));
    let expect = declared.or(req.body_length()).unwrap_or(0).min(limit);
    // En yavaş 256 KB/sn: 8 MB ~1 dk, 200 MB ~14 dk
    let deadline = std::time::Instant::now() + Duration::from_secs(30 + (expect / (256 * 1024)) as u64);
    let reader = req.as_reader();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0usize;
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err((408, "istek yarıda kaldı")),
        };
        total += n;
        if total > cap {
            return Err((413, "istek çok büyük"));
        }
        mac.update(&buf[..n]);
        sink(&buf[..n]).map_err(|_| (500, "dosya yazılamadı"))?;
        if std::time::Instant::now() > deadline {
            return Err((408, "istek çok yavaş geldi"));
        }
    }
    if declared.is_some_and(|d| d != total) {
        return Err((400, "istek eksik geldi"));
    }
    Ok(total)
}

fn seen_peer(peer: Option<IpAddr>) {
    if peer.is_some_and(home_peer) {
        phone_seen_home();
    }
    touch_client(peer.map(|p| p.to_string()));
}

/// İmzası doğrulanmış dosya: ?name=…&to=shots (ekran görüntüleri klasörü); yoksa İndirilenler › Nook Mobil
fn finish_upload(req: Request, peer: Option<IpAddr>, tmp: &Path) {
    seen_peer(peer);
    let url = req.url().to_owned();
    let query = url.split_once('?').map_or("", |(_, q)| q);
    let Some(app) = APP.lock().unwrap().clone() else {
        let _ = req.respond(err(503, "Nook hazır değil"));
        return;
    };
    let name = query_param(query, "name").map(url_decode).unwrap_or_default();
    let shots = query_param(query, "to") == Some("shots");
    let res = match save_file(&app, &name, shots, tmp) {
        Ok(path) => {
            if shots {
                let file = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                crate::system::emit_event(&app, "phone", "Telefondan dosya geldi", file);
            } else {
                // Paylaş › Nook ile gelen dosya rafa da düşer (oradan sürüklenip bırakılır)
                use tauri::Emitter;
                let _ = app.emit_to(crate::shortcut::target(&app).as_str(), "nook://shelf-phone", vec![path.to_string_lossy().into_owned()]);
            }
            json_res(200, json!({ "ok": true, "path": path.to_string_lossy() }))
        }
        Err(e) => err(500, &e),
    };
    let _ = req.respond(res);
}

/// İmzası doğrulanmış isteği yanıtla
fn finish(req: Request, peer: Option<IpAddr>, body: Vec<u8>) {
    seen_peer(peer);
    let url = req.url().to_owned();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    // Raftaki dosya telefona: büyük olabilir, belleğe alınmadan akışla
    if *req.method() == Method::Get && path == "/v1/shelf/file" {
        let id = query_param(query, "id").unwrap_or("").to_owned();
        let _ = match shelf_path(&id).and_then(|p| std::fs::File::open(p).ok()) {
            Some(f) => {
                let mut r = Response::from_file(f);
                for (k, v) in [("Content-Type", "application/octet-stream"), ("Access-Control-Allow-Origin", "*"), ("Cache-Control", "no-store")] {
                    r.add_header(Header::from_bytes(k, v).unwrap());
                }
                req.respond(r)
            }
            None => req.respond(err(404, "dosya rafta yok")),
        };
        return;
    }
    // Raftaki görselin küçük resmi (Gezgin'in küçük resmi, en çok ~256 px JPEG): telefon önbelleğe alır
    if *req.method() == Method::Get && path == "/v1/shelf/thumb" {
        let id = query_param(query, "id").unwrap_or("").to_owned();
        let res = match shelf_path(&id) {
            Some(p) => match thumb::jpeg(&p, 256) {
                Some(jpg) => {
                    let mut r = Response::from_data(jpg);
                    r.add_header(Header::from_bytes("Content-Type", "image/jpeg").unwrap());
                    cors(r)
                }
                None => err(422, "küçük resim çıkarılamadı"),
            },
            None => err(404, "dosya rafta yok"),
        };
        let _ = req.respond(res);
        return;
    }
    let res = route(req.method(), path, query, &body);
    let _ = req.respond(res);
}

/// Raftaki öğenin dosyası (yalnızca raftakiler; klasör değil — keyfi dosya okunamasın)
fn shelf_path(id: &str) -> Option<String> {
    MIRROR.lock().unwrap()["shelf"]
        .as_array()?
        .iter()
        .find(|i| i["id"].as_str() == Some(id) && !i["isDir"].as_bool().unwrap_or(false))
        .and_then(|i| i["path"].as_str().map(str::to_owned))
}

fn query_param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|kv| kv.split_once('=').filter(|(k, _)| *k == key).map(|(_, v)| v))
}

fn route(method: &Method, path: &str, query: &str, body: &[u8]) -> Response<std::io::Cursor<Vec<u8>>> {
    match (method, path) {
        (Method::Get, "/v1/status") => json_res(200, status()),
        // ?m=0,1… → o ekran (soldan sağa), ?m=all → hepsi yan yana; yoksa ana ekran
        (Method::Get, "/v1/screenshot") if !load().control => err(403, "Ekranı görmek için PC'de Nook › Ayarlar › Telefon'dan \"Telefondan uzaktan kontrol\"ü aç"),
        (Method::Get, "/v1/screenshot") => match match query_param(query, "m") {
            Some("all") => crate::imaging::capture_monitor_jpeg(None, 2560, 80),
            Some(i) => match i.parse() {
                Ok(i) => crate::imaging::capture_monitor_jpeg(Some(i), 1920, 80),
                Err(_) => Err("geçersiz ekran".into()),
            },
            None => {
                let primary = crate::imaging::monitors().iter().position(|m| m.1);
                crate::imaging::capture_monitor_jpeg(primary.or(Some(0)), 1920, 80)
            }
        } {
            Ok(jpg) => {
                let mut r = Response::from_data(jpg);
                r.add_header(Header::from_bytes("Content-Type", "image/jpeg").unwrap());
                cors(r)
            }
            Err(e) => err(500, &e),
        },
        // Uzaktan kontrol: ?m=ekran&w=uzun kenar&q=kalite&h=son karenin özeti
        (Method::Get, "/v1/rc/frame") => {
            if !load().control {
                return err(403, "Uzaktan kontrol kapalı: PC'de Nook › Ayarlar › Telefon'dan aç");
            }
            let num = |k: &str, d: u64| query_param(query, k).and_then(|v| v.parse::<u64>().ok()).unwrap_or(d);
            let app = APP.lock().unwrap().clone();
            match crate::control::frame(app.as_ref(), num("m", 0) as usize, num("w", 1280).clamp(320, 2560) as u32, num("q", 60).clamp(20, 90) as u8, num("h", 0)) {
                Ok(f) => {
                    let changed = f.jpeg.is_some();
                    let mut r = Response::from_data(f.jpeg.unwrap_or_default()).with_status_code(if changed { 200 } else { 204 });
                    r.add_header(Header::from_bytes("Content-Type", "image/jpeg").unwrap());
                    r.add_header(Header::from_bytes("x-nook-hash", f.hash.to_string()).unwrap());
                    r.add_header(Header::from_bytes("x-nook-cursor", f.cursor.map(|(x, y)| format!("{x:.4},{y:.4}")).unwrap_or_default()).unwrap());
                    r.add_header(Header::from_bytes("x-nook-locked", if f.locked { "1" } else { "0" }).unwrap());
                    cors(r)
                }
                Err(e) => err(500, &e),
            }
        }
        (Method::Post, "/v1/rc/input") => {
            if !load().control {
                return err(403, "Uzaktan kontrol kapalı: PC'de Nook › Ayarlar › Telefon'dan aç");
            }
            match serde_json::from_slice::<crate::control::Input>(body) {
                Ok(inp) => match crate::control::input(inp) {
                    Ok(()) => json_res(200, json!({ "ok": true })),
                    Err(e) => err(400, &e),
                },
                Err(e) => err(400, &format!("geçersiz istek: {e}")),
            }
        }
        // Dışarıdan açmayı sına: PC birkaç saniye uyandırma paketini dinler, telefon evin adresine gönderir
        (Method::Post, "/v1/wake/test") => match crate::outside::wake_test_start() {
            Ok(()) => json_res(200, json!({ "ok": true })),
            Err(e) => err(500, &e),
        },
        (Method::Get, "/v1/wake/test") => json_res(200, json!(crate::outside::wake_test_result())),
        // Zamanlı kapatma: { at: ms | null, action: shutdown | restart | sleep }
        (Method::Get, "/v1/power/timer") => json_res(200, json!({ "timer": crate::powertimer::get() })),
        (Method::Post, "/v1/power/timer") => {
            let v = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
            // Kurmak uzaktan kontrol iznine bağlı; kurulu zamanlayıcıyı iptal etmek her zaman serbest
            if v["at"].as_i64().is_some() && !load().control {
                return err(403, "Bilgisayarı kapatmak için PC'de Nook › Ayarlar › Telefon'dan \"Telefondan uzaktan kontrol\"ü aç");
            }
            let t = v["at"].as_i64().map(|at| crate::powertimer::PowerTimer {
                at,
                action: v["action"].as_str().unwrap_or("shutdown").to_owned(),
                from: "phone".into(),
            });
            match crate::powertimer::set(t) {
                Ok(t) => json_res(200, json!({ "timer": t })),
                Err(e) => err(400, &e),
            }
        }
        // Gizlilik kalkanı: { on: true } açar, { on: false } kapatır (kilitliyse parolasız kapanmaz)
        (Method::Post, "/v1/shield") => {
            let on = serde_json::from_slice::<Value>(body).ok().and_then(|v| v["on"].as_bool()).unwrap_or(true);
            let Some(app) = APP.lock().unwrap().clone() else { return err(503, "Nook hazır değil") };
            crate::log::write("info", &format!("telefon: kalkan {}", if on { "aç" } else { "kapat" }));
            if on {
                crate::shield::shield_on(app.clone(), false);
                crate::system::emit_event(&app, "phone", "Telefondan kalkan açıldı", "Nook Mobil");
            } else if crate::shield::is_locked(&app) {
                return err(423, "Kalkan parolayla kilitli: PC'de parolayı girerek kaldır");
            } else {
                crate::shield::shield_off(app);
            }
            json_res(200, json!({ "ok": true }))
        }
        // Mikrofon: GET → { muted }, POST { muted?: bool } (yoksa tersine çevirir). Kapatmak serbest; telefondan
        // açmak uzaktan kontrol iznine bağlı
        (Method::Get, "/v1/mic") => json_res(200, json!({ "muted": crate::quick::mic_muted_now() })),
        (Method::Post, "/v1/mic") => {
            let muted = body_json(body)["muted"].as_bool().unwrap_or_else(|| !crate::quick::mic_muted_now().unwrap_or(false));
            if !muted && !load().control {
                return err(403, "Mikrofonu telefondan açmak için PC'de Nook › Ayarlar › Telefon'dan \"Telefondan uzaktan kontrol\"ü aç");
            }
            match crate::shield::quick_mic(muted) {
                Ok(()) => {
                    crate::log::write("info", &format!("telefon: mikrofon {}", if muted { "kapatıldı" } else { "açıldı" }));
                    if let Some(app) = APP.lock().unwrap().as_ref() {
                        crate::system::emit_event(app, "phone", if muted { "Telefondan mikrofon kapatıldı" } else { "Telefondan mikrofon açıldı" }, "Nook Mobil");
                    }
                    json_res(200, json!({ "ok": true, "muted": muted }))
                }
                Err(e) => err(500, &e),
            }
        }
        (Method::Post, "/v1/power") => {
            let action = serde_json::from_slice::<Value>(body).ok().and_then(|v| v["action"].as_str().map(str::to_owned)).unwrap_or_default();
            // Kapatma, yeniden başlatma ve uyku uzaktan kontrol iznine bağlı (kilitleme ve ekranı kapatma değil)
            if matches!(action.as_str(), "shutdown" | "restart" | "sleep") && !load().control {
                return err(403, "Bilgisayarı kapatmak için PC'de Nook › Ayarlar › Telefon'dan \"Telefondan uzaktan kontrol\"ü aç");
            }
            match power(&action) {
                Ok(()) => json_res(200, json!({ "ok": true })),
                Err(e) => err(400, &e),
            }
        }
        // Şu an çalan + PC'nin ses seviyesi
        (Method::Get, "/v1/media") => {
            let (volume, muted) = crate::quick::volume_state();
            json_res(200, json!({ "media": crate::media::now_playing(), "volume": volume, "muted": muted }))
        }
        (Method::Get, "/v1/media/art") => match crate::media::artwork_bytes() {
            Some((mime, bytes)) => {
                let mut r = Response::from_data(bytes);
                r.add_header(Header::from_bytes("Content-Type", mime.as_bytes()).unwrap_or_else(|_| Header::from_bytes("Content-Type", "image/png").unwrap()));
                cors(r)
            }
            None => err(404, "kapak yok"),
        },
        // { action: toggle | next | prev } ya da { volume: 0-1 } ya da { muted: bool }
        (Method::Post, "/v1/media") => {
            let b = body_json(body);
            let r = if let Some(a) = b["action"].as_str() {
                crate::media::media_control(a.to_owned())
            } else if let Some(ms) = b["seek"].as_u64() {
                crate::media::imp_seek(ms)
            } else if let Some(v) = b["volume"].as_f64() {
                crate::quick::set_volume(v as f32)
            } else if let Some(m) = b["muted"].as_bool() {
                crate::quick::set_muted(m)
            } else {
                Err("ne yapılacağı belirtilmedi".into())
            };
            match r {
                Ok(()) => json_res(200, json!({ "ok": true })),
                Err(e) => err(400, &e),
            }
        }
        // Pano: PC'nin pano geçmişi; telefondan gelen metin PC'nin panosuna yazılır
        (Method::Get, "/v1/clips") => json_res(200, json!({ "clips": MIRROR.lock().unwrap()["clips"].clone() })),
        (Method::Get, "/v1/clips/image") => {
            let id = query_param(query, "id").unwrap_or("");
            // Yalnızca geçmişteki bir görselin dosyası (keyfi dosya okunamasın)
            let path = MIRROR.lock().unwrap()["clips"]
                .as_array()
                .and_then(|a| a.iter().find(|c| c["id"].as_str() == Some(id)))
                .and_then(|c| c["path"].as_str().map(str::to_owned));
            match path.and_then(|p| std::fs::read(p).ok()) {
                Some(bytes) => {
                    let mut r = Response::from_data(bytes);
                    r.add_header(Header::from_bytes("Content-Type", "image/png").unwrap());
                    cors(r)
                }
                None => err(404, "görsel yok"),
            }
        }
        (Method::Post, "/v1/clips") => {
            let text = body_json(body)["text"].as_str().unwrap_or("").to_owned();
            if text.is_empty() {
                return err(400, "metin boş");
            }
            match APP.lock().unwrap().as_ref() {
                Some(app) => {
                    use tauri_plugin_clipboard_manager::ClipboardExt;
                    match app.clipboard().write_text(text) {
                        Ok(()) => {
                            crate::system::emit_event(app, "phone", "Telefondan panoya geldi", "Nook Mobil");
                            json_res(200, json!({ "ok": true }))
                        }
                        Err(e) => err(500, &e.to_string()),
                    }
                }
                None => err(503, "Nook hazır değil"),
            }
        }
        // Not: sekmeler ve metinleri; değişiklik Nook'a iletilir, ayna da hemen güncellenir
        (Method::Get, "/v1/notes") => {
            let m = MIRROR.lock().unwrap();
            json_res(200, json!({ "pads": m["pads"].clone(), "padId": m["padId"].clone() }))
        }
        // { op: set | add | remove | rename, id?, text?, title? }
        (Method::Post, "/v1/notes") => {
            let b = body_json(body);
            let op = b["op"].as_str().unwrap_or("");
            if !matches!(op, "set" | "add" | "remove" | "rename") {
                return err(400, "bilinmeyen not işlemi");
            }
            let mut cmd = b.clone();
            // Yeni sekmenin kimliği burada verilir ki telefon hemen o sekmeye geçebilsin
            if op == "add" && cmd["id"].as_str().is_none() {
                let mut buf = [0u8; 12];
                let _ = getrandom::getrandom(&mut buf);
                cmd["id"] = Value::String(hex(&buf));
            }
            apply_note(&cmd);
            match APP.lock().unwrap().as_ref() {
                Some(app) => {
                    use tauri::Emitter;
                    let _ = app.emit_to(crate::window::ISLAND, "nook://remote", json!({ "kind": "note", "cmd": cmd }));
                    json_res(200, json!({ "ok": true, "id": cmd["id"] }))
                }
                None => err(503, "Nook hazır değil"),
            }
        }
        // Claude Code: oturumlar, bekleyen onaylar, plan kullanımı (PC'deki adanın aynası)
        (Method::Get, "/v1/claude") => {
            let m = MIRROR.lock().unwrap();
            let mut c = m["claude"].clone();
            // Telefon bildirimlerini toparlarken: PC'de "Claude onayları telefona da gelsin" kapalıysa göstermez
            if c.is_object() {
                c["phonePush"] = Value::Bool(m["push"]["claude"].as_bool().unwrap_or(true));
            }
            json_res(200, c)
        }
        // Onay isteğine telefondan cevap: { askId, decision: allow | always | deny | {"answers":…} }
        (Method::Post, "/v1/claude/decide") => {
            let b = body_json(body);
            let Some(id) = b["askId"].as_u64() else { return err(400, "istek yok") };
            let decision = match &b["decision"] {
                Value::String(s) if matches!(s.as_str(), "allow" | "always" | "deny") => s.clone(),
                v @ Value::Object(_) => v.to_string(),
                _ => return err(400, "geçersiz cevap"),
            };
            // "Her zaman" kalıcı izin kuralı ekler: uzaktan kontrol iznine bağlı (izin ver / reddet her zaman serbest)
            if decision == "always" && !load().control {
                return err(403, "\"Her zaman\" izni için PC'de Nook › Ayarlar › Telefon'dan \"Telefondan uzaktan kontrol\"ü aç");
            }
            crate::claude::claude_decide(id, decision);
            json_res(200, json!({ "ok": true }))
        }
        // Telefondan Claude'a istek: { session, text } → oturumun terminaline yazılır, Enter'a basılır
        (Method::Post, "/v1/claude/send") => {
            // Terminale komut yazmak bilgisayarı kullanmak demek: uzaktan kontrol iznine bağlı
            if !load().control {
                return err(403, "Claude'a telefondan yazmak için PC'de Nook › Ayarlar › Telefon'dan \"Telefondan uzaktan kontrol\"ü aç");
            }
            let b = body_json(body);
            let Some(session) = b["session"].as_str() else { return err(400, "oturum yok") };
            let text = b["text"].as_str().unwrap_or_default();
            crate::log::write("info", "telefon: Claude'a istek yazıldı");
            match crate::claude::send_prompt(session, text) {
                Ok(()) => json_res(200, json!({ "ok": true })),
                Err(e) => err(409, &e),
            }
        }
        // Görünüm: telefondan Nook'un gövdesi, rengi, aksesuarları { look, color }
        (Method::Post, "/v1/look") => {
            let b = body_json(body);
            if !b["look"].is_object() {
                return err(400, "görünüm yok");
            }
            let color = b["color"].as_str().filter(|c| c.len() == 7 && c.starts_with('#')).map(str::to_owned);
            // Telefon bir sonraki durum isteğinde yeni görünümü hemen görsün (PC kendi profilini sonra yine yazar)
            {
                let mut p = PROFILE.lock().unwrap();
                if p.is_object() {
                    p["look"] = b["look"].clone();
                    if let Some(c) = &color {
                        p["color"] = Value::String(c.clone());
                    }
                }
            }
            match APP.lock().unwrap().as_ref() {
                Some(app) => {
                    use tauri::Emitter;
                    let _ = app.emit_to(crate::window::ISLAND, "nook://remote", json!({ "kind": "look", "look": b["look"], "color": color }));
                    json_res(200, json!({ "ok": true }))
                }
                None => err(503, "Nook hazır değil"),
            }
        }
        // Hum: telefonun mikrofonundan 16 kHz mono s16le ses; PC tanır, geçmişe (ve Argus'a) yazar
        (Method::Post, "/v1/hum") => {
            let samples: Vec<f32> = body.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
            if samples.len() < 16_000 * 2 {
                return err(400, "ses çok kısa");
            }
            let Some(app) = APP.lock().unwrap().clone() else { return err(503, "Nook hazır değil") };
            // Ön yüz henüz açılmadıysa (PC yeni açıldı) bulunan şarkıyı geçmişe yazacak kimse yok: telefon sonra yeniden dener
            if MIRROR.lock().unwrap().is_null() {
                return err(503, "Nook hazır değil");
            }
            // PC kapalıyken kaydedilip sonradan gönderilen dinleme: ne kadar önce duyulduğu
            let ago = query_param(query, "ago").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            let out = crate::hum::phone(&app, &samples, ago);
            if let crate::hum::Outcome::Found { track } = &out {
                crate::system::emit_event(&app, "phone", format!("Telefon duydu: {}", track.title), track.artist.clone());
            }
            json_res(200, json!(out))
        }
        // Raf: PC'deki raftaki öğeler (dosya yolları telefona gitmez)
        (Method::Get, "/v1/shelf") => {
            let items: Vec<Value> = MIRROR.lock().unwrap()["shelf"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|i| json!({ "id": i["id"], "name": i["name"], "ext": i["ext"], "size": i["size"], "isDir": i["isDir"], "isImage": i["isImage"], "pinned": i["pinned"], "addedAt": i["addedAt"] }))
                        .collect()
                })
                .unwrap_or_default();
            json_res(200, json!({ "items": items }))
        }
        // { op: remove, id }
        (Method::Post, "/v1/shelf") => {
            let b = body_json(body);
            let id = b["id"].as_str().unwrap_or("").to_owned();
            if b["op"].as_str() != Some("remove") || id.is_empty() {
                return err(400, "bilinmeyen raf işlemi");
            }
            if let Some(a) = MIRROR.lock().unwrap()["shelf"].as_array_mut() {
                a.retain(|i| i["id"].as_str() != Some(&id));
            }
            match APP.lock().unwrap().as_ref() {
                Some(app) => {
                    use tauri::Emitter;
                    let _ = app.emit_to(crate::window::ISLAND, "nook://remote", json!({ "kind": "shelf", "op": "remove", "id": id }));
                    json_res(200, json!({ "ok": true }))
                }
                None => err(503, "Nook hazır değil"),
            }
        }
        // Su hatırlatması: telefon PC'nin sayacını izler, cevap iki tarafta da kapatır
        (Method::Get, "/v1/water") => json_res(200, MIRROR.lock().unwrap()["water"].clone()),
        // { op: drank | snooze, own?: telefon kendi sayacıyla hatırlattı }
        (Method::Post, "/v1/water") => {
            let b = body_json(body);
            let op = b["op"].as_str().unwrap_or("");
            if !matches!(op, "drank" | "snooze") {
                return err(400, "bilinmeyen işlem");
            }
            match APP.lock().unwrap().as_ref() {
                Some(app) => {
                    use tauri::Emitter;
                    let _ = app.emit_to(crate::window::ISLAND, "nook://remote", json!({ "kind": "water", "op": op, "own": b["own"].as_bool().unwrap_or(false) }));
                    // Ayna ön yüz cevabı işleyene kadar eski kalmasın
                    MIRROR.lock().unwrap()["water"]["due"] = Value::Bool(false);
                    json_res(200, json!({ "ok": true }))
                }
                None => err(503, "Nook hazır değil"),
            }
        }
        (Method::Get, "/v1/hum") => json_res(200, json!({ "hums": MIRROR.lock().unwrap()["hums"].clone() })),
        // Telefondaki olay: { event: charging | unplugged | wifi } (wifi yalnızca "buradayım" demek; eve gelmeyi
        // isteğin geldiği ağdan handle() anlar)
        (Method::Post, "/v1/phone-event") => {
            let b = body_json(body);
            match b["event"].as_str().unwrap_or("") {
                e @ ("charging" | "unplugged") => {
                    // Yeni telefon pili de gönderir
                    if let Some(p) = b["battery"].as_u64().filter(|p| *p <= 100) {
                        *PHONE_BATTERY.lock().unwrap() = Some((p as u8, e == "charging", now_ms()));
                    }
                    phone_event(e)
                }
                // Telefon Wi-Fi'ye bağlandı ve son on dakikada uzun aradan sonra ev ağından görüldü
                "wifi" => {
                    if CAME_BACK.lock().unwrap().take().is_some_and(|t| t.elapsed() < Duration::from_secs(600)) {
                        phone_event("home");
                    }
                }
                _ => return err(400, "bilinmeyen olay"),
            }
            json_res(200, json!({ "ok": true }))
        }
        // Kısayollar: tuşlar ve otomasyonlar (yollar telefona gitmez)
        (Method::Get, "/v1/deck") => {
            let m = MIRROR.lock().unwrap();
            json_res(200, json!({ "keys": m["deck"].clone(), "autos": m["autos"].clone() }))
        }
        // { op: run, id } tuşa bas · { op: auto, id, on } otomasyonu aç/kapa · { op: run-auto, id } otomasyonu şimdi çalıştır
        (Method::Post, "/v1/deck") => {
            let b = body_json(body);
            let op = b["op"].as_str().unwrap_or("");
            let id = b["id"].as_str().unwrap_or("").to_owned();
            if !matches!(op, "run" | "auto" | "run-auto") || id.is_empty() {
                return err(400, "bilinmeyen kısayol işlemi");
            }
            // Tuşlar ve otomasyonlar PC'de her şeyi yapabilir: çalıştırmak ve otomasyonu açmak uzaktan kontrol iznine
            // bağlı (kapatmak her zaman serbest)
            if (op != "auto" || b["on"].as_bool() == Some(true)) && !load().control {
                return err(403, "Kısayolları telefondan çalıştırmak için PC'de Nook › Ayarlar › Telefon'dan \"Telefondan uzaktan kontrol\"ü aç");
            }
            // Ayna ön yüz işleyene kadar eski kalmasın
            if op == "auto" {
                if let Some(a) = MIRROR.lock().unwrap()["autos"].as_array_mut().and_then(|l| l.iter_mut().find(|a| a["id"].as_str() == Some(&id))) {
                    a["on"] = Value::Bool(b["on"].as_bool().unwrap_or(false));
                }
            }
            match APP.lock().unwrap().as_ref() {
                Some(app) => {
                    use tauri::Emitter;
                    let _ = app.emit_to(crate::window::ISLAND, "nook://remote", json!({ "kind": "deck", "op": op, "id": id, "on": b["on"].as_bool().unwrap_or(false) }));
                    json_res(200, json!({ "ok": true }))
                }
                None => err(503, "Nook hazır değil"),
            }
        }
        // Yama notları (en yeni sürüm önce)
        (Method::Get, "/v1/patch-notes") => json_res(200, json!({ "notes": PATCH_NOTES.lock().unwrap().clone() })),
        // Nook'un günlüğü (en yeni önce)
        (Method::Get, "/v1/diary") => json_res(200, json!({ "diary": MIRROR.lock().unwrap()["diary"].clone() })),
        // Uzaktan açma ve bağlantı hazırlığının tamamı: telefon saklar, PC kapalıyken de gösterir
        (Method::Get, "/v1/setup") => json_res(200, crate::outside::setup_report()),
        // Telefona gelen bildirim → Nook'un bildirimleri (Windows'unkilerle aynı akış)
        (Method::Post, "/v1/notify") => {
            let b = body_json(body);
            let Some(app) = APP.lock().unwrap().clone() else { return err(503, "Nook hazır değil") };
            let s = |k: &str| b[k].as_str().unwrap_or("").trim().to_owned();
            if s("title").is_empty() && s("text").is_empty() {
                return err(400, "bildirim boş");
            }
            use tauri::Emitter;
            let name = s("app");
            crate::log::write("info", &format!("telefon bildirimi: {}", if name.is_empty() { "?" } else { &name }));
            let _ = app.emit(
                "nook://notification",
                json!({
                    "id": -now_ms(),
                    "app": if name.is_empty() { "Telefon".to_owned() } else { format!("{name} · Telefon") },
                    "appId": format!("phone:{}", s("pkg")),
                    "title": if s("title").is_empty() { name.clone() } else { s("title") },
                    "body": s("text"),
                    "icon": b["icon"].as_str().filter(|i| i.starts_with("data:image/")),
                    "phone": true,
                    "replyKey": b["replyKey"].as_str().filter(|k| !k.is_empty()),
                    // Telefondaki bildirimin anahtarı: telefonda kalkınca PC'den de kalksın
                    "phoneKey": b["key"].as_str().filter(|k| !k.is_empty()),
                    // PC kapalıyken telefonda bekleyip şimdi gelen: listeye girsin, adada kart açmasın
                    "quiet": b["at"].as_i64().is_some_and(|at| now_ms() - at > 120_000),
                    // Gelen arama: kartta Reddet / Sessize al (telefon yapabiliyorsa)
                    "call": b["call"].as_bool().unwrap_or(false).then(|| json!({
                        "canDecline": b["canDecline"].as_bool().unwrap_or(false),
                        "canMute": b["canMute"].as_bool().unwrap_or(false),
                    })),
                }),
            );
            json_res(200, json!({ "ok": true }))
        }
        // Telefonda kapatılan / açılan / okunan bildirim PC'deki listeden ve adadan da kalksın
        (Method::Post, "/v1/notify/removed") => {
            let b = body_json(body);
            let Some(app) = APP.lock().unwrap().clone() else { return err(503, "Nook hazır değil") };
            let Some(key) = b["key"].as_str().filter(|k| !k.is_empty()) else { return err(400, "anahtar yok") };
            use tauri::Emitter;
            let _ = app.emit("nook://notification-removed", json!({ "phoneKey": key }));
            json_res(200, json!({ "ok": true }))
        }
        // PC'den yazılan bildirim yanıtlarını (WhatsApp, Telegram…) telefona uzun-yoklamayla ilet
        // ?after=N: telefon N'ye kadarkileri aldı (silinir), sonrakiler gönderilir. Eski telefon (after yok):
        // gönderilenler hemen silinir
        (Method::Get, "/v1/notify/replies") => {
            let after = query_param(query, "after").and_then(|v| v.parse::<u64>().ok());
            // Yeni telefon: istediği haberler ve pili (eski telefon göndermez)
            if let Some(kinds) = query_param(query, "push") {
                push_subscribe(kinds);
            }
            if let Some(b) = query_param(query, "bat").and_then(|v| v.parse::<u8>().ok()).filter(|b| *b <= 100) {
                *PHONE_BATTERY.lock().unwrap() = Some((b, query_param(query, "chg") == Some("1"), now_ms()));
            }
            let seq = |v: &Value| v["seq"].as_u64().unwrap_or(0);
            let (lock, cvar) = &REPLIES;
            let mut guard = lock.lock().unwrap();
            if let Some(a) = after {
                guard.retain(|v| seq(v) > a);
            }
            let now = now_ms();
            guard.retain(|v| v["push"].is_null() || now - v["at"].as_i64().unwrap_or(now) < PUSH_TTL_MS);
            if guard.is_empty() {
                let (g, _) = cvar.wait_timeout(guard, Duration::from_secs(20)).unwrap();
                guard = g;
            }
            let list: Vec<Value> = match after {
                // Teslim edildi (onayı gelmese de süre dolunca "ulaşılamadı" denmesin)
                Some(a) => guard
                    .iter_mut()
                    .filter(|v| seq(v) > a)
                    .map(|v| {
                        v["sent"] = Value::Bool(true);
                        v.clone()
                    })
                    .collect(),
                None => guard.drain(..).collect(),
            };
            json_res(200, json!({ "replies": list }))
        }
        // Telefon yanıtı gönderebildi mi: { replyKey, ok, error? } → adaya (gönderilemediyse hata gösterebilsin)
        (Method::Post, "/v1/notify/reply-result") => {
            let b = body_json(body);
            let Some(key) = b["replyKey"].as_str().filter(|k| !k.is_empty()) else { return err(400, "anahtar yok") };
            let ok = b["ok"].as_bool().unwrap_or(false);
            reply_result(key, ok, b["error"].as_str().unwrap_or("Telefon yanıtı gönderemedi"));
            json_res(200, json!({ "ok": true }))
        }
        (_, p) if p.starts_with("/v1/argus/") => argus(method, p, query, body),
        _ => err(404, "bilinmeyen istek"),
    }
}

/// "a%20b" → "a b" (UTF-8)
fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hexv = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
        if b[i] == b'%' && i + 3 <= b.len() {
            if let (Some(h), Some(l)) = (hexv(b[i + 1]), hexv(b[i + 2])) {
                out.push(h << 4 | l);
                i += 3;
                continue;
            }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Telefondan gelen dosyayı (geçici dosyadan) yerine taşır; ad temizlenir, aynı adda dosya varsa "(2)" eklenir
fn save_file(app: &AppHandle, name: &str, shots: bool, tmp: &Path) -> Result<PathBuf, String> {
    use tauri::Manager;
    if std::fs::metadata(tmp).map_or(0, |m| m.len()) == 0 {
        return Err("dosya boş".into());
    }
    let dir = if shots {
        crate::system::screenshots_dir(app).or_else(|| app.path().picture_dir().ok()).ok_or("Resimler klasörü bulunamadı")?
    } else {
        app.path().download_dir().map_err(|e| e.to_string())?.join("Nook Mobil")
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let clean: String = name.chars().map(|c| if c.is_control() || r#"\/:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_matches('.').to_owned();
    let clean = if clean.is_empty() { format!("telefon-{}.bin", now_ms()) } else { clean };
    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_owned(), format!(".{e}")),
        _ => (clean.clone(), String::new()),
    };
    let mut path = dir.join(&clean);
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    // Geçici klasör başka diskteyse taşınamaz: kopyalanır (geçici dosyayı çağıran siler)
    if std::fs::rename(tmp, &path).is_err() {
        std::fs::copy(tmp, &path).map_err(|e| e.to_string())?;
    }
    crate::log::write("info", &format!("telefondan dosya: {}", path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()));
    Ok(path)
}

fn body_json(body: &[u8]) -> Value {
    serde_json::from_slice(body).unwrap_or(Value::Null)
}

/// Argus (telefondaki Argus Nook'u). Yazma işleri Argus'un kendi sunucusundan geçer (kapalıysa görünmez açılır).
fn argus(method: &Method, path: &str, query: &str, body: &[u8]) -> Response<std::io::Cursor<Vec<u8>>> {
    use crate::argus as a;
    let result: Result<Value, String> = match (method, path) {
        // Nook'un Argus özeti: diziler (sıradaki bölüm), filmler, afişler (/medya/… → proxy ile)
        (Method::Get, "/v1/argus/summary") => {
            let today = query_param(query, "today").unwrap_or("").to_owned();
            let app = APP.lock().unwrap().clone();
            let profile = PROFILE.lock().unwrap()["argusProfile"].as_str().filter(|p| !p.is_empty()).map(str::to_owned);
            match app.and_then(|app| a::snapshot_blocking(&app, profile, today, None)) {
                Some(snap) => {
                    let mut v = serde_json::to_value(snap).unwrap_or(Value::Null);
                    // Afişler PC'deki dosya yolu; telefon /medya/… adresiyle proxy'den ister
                    if let Some(items) = v.get_mut("items").and_then(|x| x.as_array_mut()) {
                        for it in items {
                            let rel = it["poster"].as_str().and_then(|p| {
                                let p = p.replace('\\', "/");
                                p.find("/medya/").map(|i| p[i..].to_owned())
                            });
                            it["poster"] = rel.map(Value::String).unwrap_or(Value::Null);
                        }
                    }
                    Ok(v)
                }
                None => Err("Bu bilgisayarda Argus bulunamadı".into()),
            }
        }
        (Method::Post, "/v1/argus/mark") => {
            let b = body_json(body);
            let u = |k: &str| b[k].as_u64().map(|x| x as u32);
            a::phone_keepalive().and_then(|_| {
                a::mark_blocking(
                    b["rowId"].as_str().unwrap_or("").to_owned(),
                    u("season"),
                    u("episode"),
                    b["status"].as_str().map(str::to_owned),
                    b["today"].as_str().unwrap_or("").to_owned(),
                )
                .map(|r| serde_json::to_value(r).unwrap_or(Value::Null))
            })
        }
        (Method::Get, "/v1/argus/episodes") => a::episodes_for(query_param(query, "rowId").unwrap_or("")),
        // { rowId, add: [[sezon, bölüm]…], remove: [[sezon, bölüm]…], today }
        (Method::Post, "/v1/argus/episodes") => {
            let b = body_json(body);
            let pairs = |k: &str| -> Vec<(u32, u32)> {
                b[k].as_array()
                    .map(|a| a.iter().filter_map(|p| Some((p.get(0)?.as_u64()? as u32, p.get(1)?.as_u64()? as u32))).collect())
                    .unwrap_or_default()
            };
            a::phone_keepalive().and_then(|_| {
                a::set_episodes_blocking(b["rowId"].as_str().unwrap_or(""), &pairs("add"), &pairs("remove"), b["today"].as_str().unwrap_or(""))
                    .map(|r| serde_json::to_value(r).unwrap_or(Value::Null))
            })
        }
        (Method::Post, "/v1/argus/search") => {
            let b = body_json(body);
            a::tmdb_search_blocking(b["query"].as_str().unwrap_or("").to_owned(), b["lang"].as_str().unwrap_or("tr-TR").to_owned())
                .map(|hits| serde_json::to_value(hits).unwrap_or(Value::Null))
        }
        (Method::Post, "/v1/argus/add") => {
            let b = body_json(body);
            a::phone_keepalive().and_then(|_| {
                a::tmdb_add_blocking(b["tmdbId"].as_u64().unwrap_or(0), b["mediaType"].as_str().unwrap_or("").to_owned()).map(|id| json!({ "rowId": id }))
            })
        }
        // Argus'un kendi API'si ve görselleri, aynen ("Ne izlesem?" Argus'un ayarlarıyla telefonda çalışır)
        (m, p) if p.starts_with("/v1/argus/proxy/") => {
            let target = format!("/{}{}", &p["/v1/argus/proxy/".len()..], if query.is_empty() { String::new() } else { format!("?{query}") });
            return match a::phone_proxy(m.as_str(), &target, body) {
                Ok((status, ctype, bytes)) => {
                    let mut r = Response::from_data(bytes).with_status_code(status);
                    r.add_header(Header::from_bytes("Content-Type", ctype.as_bytes()).unwrap_or_else(|_| Header::from_bytes("Content-Type", "application/octet-stream").unwrap()));
                    cors(r)
                }
                Err(e) => err(502, &e),
            };
        }
        _ => return err(404, "bilinmeyen Argus isteği"),
    };
    match result {
        Ok(v) => json_res(200, v),
        Err(e) if e == "nokey" => err(400, "Argus'ta TMDB API anahtarı yok (Argus › Ayarlar › Veritabanı › API)"),
        Err(e) => err(500, &e),
    }
}

fn claude_summary() -> Value {
    let m = MIRROR.lock().unwrap();
    let c = &m["claude"];
    if !c["present"].as_bool().unwrap_or(false) {
        return Value::Null;
    }
    let sessions = c["sessions"].as_array().map(Vec::as_slice).unwrap_or_default();
    json!({
        "asks": c["asks"].as_array().map_or(0, Vec::len),
        "working": sessions.iter().filter(|s| s["state"] == "working").count(),
        "sessions": sessions.len(),
    })
}

fn status() -> Value {
    // Telefon bakıyor: ölçümler bir süre tam hızda tazelensin
    crate::system::touch();
    json!({
        "name": host_name(),
        "version": env!("CARGO_PKG_VERSION"),
        "locked": crate::system::screen_locked(),
        "uptimeSec": crate::shield::system_uptime(),
        "stats": *crate::system::LATEST.lock().unwrap(),
        "mac": net::primary_mac(),
        // Telefon eşleşmedeki adresleri bununla tazeler (sonradan Tailscale kurulunca kodu yeniden okutmaya gerek yok)
        "hosts": net::addresses(),
        // Dışarıdan açma: evin internet adresi (modem uyandırma paketini PC'ye iletir)
        "wan": crate::outside::home_ip(),
        "nook": *PROFILE.lock().unwrap(),
        "screenOff": screen_off(),
        // Uzaktan kontrol PC'de açılmış mı (kapalıysa telefon nasıl açılacağını söyler)
        "control": load().control,
        // Ana ekrandaki Claude çipi: kaç onay bekliyor, kaç oturum çalışıyor
        "claude": claude_summary(),
        // Ana ekrandaki su kartı: PC'deki bugünkü sayı ve hedef
        "water": MIRROR.lock().unwrap()["water"].clone(),
        // Argus kurulu mu (yoksa telefon Argus kutucuğunu gizler)
        "argus": crate::argus::argus_dir().is_some(),
        // Soldan sağa; ekran görüntüsünde ?m= bu sırayla
        // Zamanlı kapatma ve kalkan (telefonun PC ekranında)
        "powerTimer": crate::powertimer::get(),
        "shield": APP.lock().unwrap().as_ref().is_some_and(crate::shield::is_on),
        "monitors": crate::imaging::monitors().iter().map(|((_, _, w, h), primary)| json!({ "width": w, "height": h, "primary": primary })).collect::<Vec<_>>(),
    })
}

/// Kapat / yeniden başlat / uyku: yanıt telefona ulaşsın diye biraz bekleyip yapılır.
fn power(action: &str) -> Result<(), String> {
    let label = match action {
        "shutdown" => "Telefondan kapatılıyor",
        "restart" => "Telefondan yeniden başlatılıyor",
        "sleep" => "Telefondan uyku moduna alınıyor",
        "lock" => "Telefondan kilitlendi",
        "screen-off" => "Telefondan ekran kapatıldı",
        "screen-on" => "Telefondan ekran açıldı",
        _ => return Err("bilinmeyen işlem".into()),
    };
    *SCREEN_OFF_AT.lock().unwrap() = (action == "screen-off").then(|| std::time::Instant::now() + Duration::from_millis(200));
    crate::log::write("info", &format!("telefon: {action}"));
    if let Some(app) = APP.lock().unwrap().as_ref() {
        crate::system::emit_event(app, "phone", label, "Nook Mobil");
    }
    let action = action.to_owned();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(if matches!(action.as_str(), "lock" | "screen-off" | "screen-on") { 200 } else { 2500 }));
        let r = match action.as_str() {
            "shutdown" => power::exit(false),
            "restart" => power::exit(true),
            "sleep" => power::sleep(),
            "lock" => crate::quick::quick_action("lock".into()),
            "screen-on" => crate::quick::screen_on(),
            _ => crate::quick::quick_action("screen-off".into()),
        };
        if let Err(e) = r {
            crate::log::write("error", &format!("telefon: {action} başarısız: {e}"));
        }
    });
    Ok(())
}

/// Telefondan kapatılan ekran hâlâ kapalı mı: o andan beri klavye ya da fare kullanılmadıysa
fn screen_off() -> bool {
    let Some(at) = *SCREEN_OFF_AT.lock().unwrap() else { return false };
    crate::tracker::system_idle().is_some_and(|idle| idle >= at.elapsed())
}

fn host_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into())
}

// ---------------------------------------------------------------- Ayarlar komutları

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    enabled: bool,
    running: bool,
    name: String,
    port: u16,
    /// Telefonun deneyeceği adresler (önce Tailscale, sonra yerel ağ)
    hosts: Vec<String>,
    tailscale: bool,
    mac: Option<String>,
    /// Eşleşme QR kodu (SVG); köprü kapalıyken yok
    qr: Option<String>,
    /// Nook Mobil'i indirme bağlantısının QR kodu (en son sürümün APK'sı)
    app_qr: Option<String>,
    /// Telefondan uzaktan kontrol açık mı
    control: bool,
    /// Telefonun son istek attığı an (ms epoch)
    pub last_seen: Option<u64>,
    /// Son bağlanan telefonun IP adresi
    pub last_ip: Option<String>,
}

fn pair_url(cfg: &Config, hosts: &[String], mac: Option<&str>) -> String {
    let enc = |s: &str| s.replace('%', "%25").replace('&', "%26").replace(' ', "%20").replace('#', "%23");
    format!(
        "nook://pair?v=1&n={}&h={}&p={PORT}&k={}&m={}",
        enc(&host_name()),
        enc(&hosts.join(",")),
        cfg.secret,
        mac.unwrap_or("")
    )
}

pub(crate) fn qr_svg(data: &str) -> Option<String> {
    use qrcode::render::svg;
    let code = qrcode::QrCode::with_error_correction_level(data, qrcode::EcLevel::M).ok()?;
    Some(code.render::<svg::Color>().min_dimensions(180, 180).quiet_zone(true).dark_color(svg::Color("#000")).light_color(svg::Color("#fff")).build())
}

#[tauri::command(async)]
pub fn remote_info() -> Info {
    let cfg = load();
    let hosts = net::addresses();
    let mac = net::primary_mac();
    let qr = cfg.enabled.then(|| qr_svg(&pair_url(&cfg, &hosts, mac.as_deref()))).flatten();
    let last_seen = LAST_SEEN.lock().ok().and_then(|g| *g);
    let last_ip = LAST_CLIENT_IP.lock().ok().and_then(|g| g.clone());
    Info {
        enabled: cfg.enabled,
        running: RUNNING.load(Ordering::SeqCst),
        name: host_name(),
        port: PORT,
        tailscale: hosts.iter().any(|h| h.starts_with("100.")),
        hosts,
        mac,
        qr,
        app_qr: qr_svg("https://github.com/lukosovian/nook/releases/latest/download/NookMobil.apk"),
        control: cfg.control,
        last_seen,
        last_ip,
    }
}

#[tauri::command]
pub fn remote_test_notification() -> Result<(), String> {
    if let Some(app) = APP.lock().unwrap().as_ref() {
        crate::system::emit_event(app, "phone", "Nook Mobil Bağlantı Testi", "PC ile telefon başarıyla haberleşiyor ✨");
    }
    let _ = queue_reply("test_ping".to_owned(), "Bağlantı başarılı! PC ile telefon sorunsuz haberleşiyor ✨".to_owned());
    Ok(())
}

#[tauri::command]
pub fn remote_control_set(on: bool) -> Info {
    let mut cfg = load();
    cfg.control = on;
    store(cfg);
    crate::log::write("info", &format!("telefondan uzaktan kontrol {}", if on { "açıldı" } else { "kapandı" }));
    remote_info()
}

/// Köprü açık mı: ön yüz kapalıyken telefon aynasını hiç hazırlamaz
#[tauri::command]
pub fn remote_enabled() -> bool {
    enabled()
}

#[tauri::command]
pub fn remote_set(enabled: bool) -> Info {
    let mut cfg = load();
    cfg.enabled = enabled;
    store(cfg);
    if let Some(app) = APP.lock().unwrap().as_ref() {
        let _ = tauri::Emitter::emit(app, "nook://remote-enabled", enabled);
    }
    if enabled {
        start();
    } else {
        stop();
    }
    remote_info()
}

/// Telefondan gelen not değişikliğini aynaya da uygular (ön yüz sonra kendi aynasını gönderir)
fn apply_note(cmd: &Value) {
    let mut m = MIRROR.lock().unwrap();
    if !m["pads"].is_array() {
        m["pads"] = Value::Array(Vec::new());
    }
    let id = cmd["id"].as_str().unwrap_or("").to_owned();
    let pads = m["pads"].as_array_mut().unwrap();
    match cmd["op"].as_str().unwrap_or("") {
        "set" => {
            if let Some(p) = pads.iter_mut().find(|p| p["id"].as_str() == Some(&id)) {
                p["text"] = cmd["text"].clone();
            }
        }
        "rename" => {
            if let Some(p) = pads.iter_mut().find(|p| p["id"].as_str() == Some(&id)) {
                p["title"] = cmd["title"].clone();
            }
        }
        "remove" => pads.retain(|p| p["id"].as_str() != Some(&id)),
        "add" => pads.push(json!({ "id": id, "title": cmd["title"].as_str().unwrap_or("Not"), "text": cmd["text"].as_str().unwrap_or("") })),
        _ => {}
    }
}

/// Ön yüz pano geçmişini ve not sekmelerini gönderir: { clips, pads, padId }
#[tauri::command]
pub fn remote_mirror(data: Value) {
    let ids = |v: &Value| -> Vec<u64> { v["claude"]["asks"].as_array().map(|a| a.iter().filter_map(|x| x["askId"].as_u64()).collect()).unwrap_or_default() };
    let asks = data["claude"]["asks"].as_array().cloned().unwrap_or_default();
    let now = ids(&data);
    // PC'de "Claude onayları telefona da gelsin" (eski ön yüz göndermez: açık sayılır)
    let on = data["push"]["claude"].as_bool().unwrap_or(true);
    let before = {
        let mut m = MIRROR.lock().unwrap();
        let before = ids(&m);
        *m = data;
        before
    };
    // Yeni onay isteği telefona bildirim olarak; adada (ya da başka yerden) cevaplanan telefondan da kalkar
    for a in asks.iter().filter(|a| a["askId"].as_u64().is_some_and(|id| !before.contains(&id))) {
        if on {
            push("claude", json!({ "id": a["askId"], "tool": a["tool"], "title": a["title"], "detail": a["detail"], "project": a["project"], "question": !a["questions"].is_null() }));
        }
    }
    for id in before.iter().filter(|id| !now.contains(id)) {
        push("claude-gone", json!({ "id": id }));
    }
}

/// Telefonun istediği haberler (yoklamadaki ?push=); listede olmayanlar artık istenmiyor
fn push_subscribe(kinds: &str) {
    let now = std::time::Instant::now();
    *PUSH_WANT.lock().unwrap() = kinds.split(',').filter(|k| !k.is_empty()).map(|k| (k.to_owned(), now)).collect();
    if push_wanted("media") {
        watch_media();
    }
}

/// Telefon bu haberi istiyor ve son yoklaması taze (claude-gone gibi alt türler ana türe bakar)
fn push_wanted(kind: &str) -> bool {
    let base = kind.split('-').next().unwrap_or(kind);
    RUNNING.load(Ordering::SeqCst) && PUSH_WANT.lock().unwrap().iter().any(|(k, t)| k == base && t.elapsed() < PUSH_FRESH)
}

/// Telefona haber: aynı türün (ve aynı kimliğin) alınmamış eskisi yenisiyle değişir. İstenmiyorsa false
fn push(kind: &str, mut item: Value) -> bool {
    if !push_wanted(kind) {
        return false;
    }
    item["push"] = Value::String(kind.to_owned());
    item["at"] = json!(now_ms());
    {
        // "claude-gone" gelince aynı isteğin henüz alınmamış "claude"u da gereksiz
        let base = |k: &str| k.split('-').next().unwrap_or(k).to_owned();
        let mut guard = REPLIES.0.lock().unwrap();
        guard.retain(|v| !(v["push"].as_str().is_some_and(|k| base(k) == base(kind)) && v["id"] == item["id"]));
    }
    push_reply(item);
    true
}

/// Telefon müziği istedikçe: parça, oynatma ya da kapak değişince telefona (kilit ekranındaki kumanda)
fn watch_media() {
    if MEDIA_WATCH.swap(true, Ordering::SeqCst) {
        return;
    }
    thread::spawn(|| {
        let mut last: Option<String> = None;
        while push_wanted("media") {
            let m = crate::media::now_playing();
            let sig = m.as_ref().map(|m| format!("{}|{}|{}|{}|{}", m["trackKey"], m["playing"], m["hasArt"], m["title"], m["artist"])).unwrap_or_default();
            if last.as_deref() != Some(sig.as_str()) {
                last = Some(sig);
                push("media", json!({ "media": m }));
            }
            thread::sleep(Duration::from_millis(1500));
        }
        MEDIA_WATCH.store(false, Ordering::SeqCst);
    });
}

#[derive(Serialize)]
pub struct PhoneLink {
    /// Telefonun şu an alabildiği haberler: claude, clip, find, media
    can: Vec<String>,
    /// { percent, charging, at }; yarım saattir haber yoksa null
    battery: Option<Value>,
}

/// Ada için: telefon şu an neleri alabiliyor, pili kaç
#[tauri::command]
pub fn remote_phone() -> PhoneLink {
    let can = if RUNNING.load(Ordering::SeqCst) {
        PUSH_WANT.lock().unwrap().iter().filter(|(_, t)| t.elapsed() < PUSH_FRESH).map(|(k, _)| k.clone()).collect()
    } else {
        Vec::new()
    };
    let battery = PHONE_BATTERY
        .lock()
        .unwrap()
        .filter(|(_, _, at)| now_ms() - at < 30 * 60_000)
        .map(|(p, c, at)| json!({ "percent": p, "charging": c, "at": at }));
    PhoneLink { can, battery }
}

/// Panodaki metni telefona: telefonda "PC'den kopyalandı" bildirimi, "Kopyala" ile telefonun panosuna
#[tauri::command]
pub fn remote_push_clip(text: String) -> Result<(), String> {
    let text: String = text.chars().take(50_000).collect();
    if text.trim().is_empty() {
        return Err("Metin boş".into());
    }
    if !push("clip", json!({ "text": text })) {
        return Err("Telefona ulaşılamıyor".into());
    }
    crate::log::write("info", "pano telefona gönderildi");
    Ok(())
}

/// Telefonumu bul: telefon sessizde de en yüksek sesle çalar, "Buldum" deyince susar
#[tauri::command]
pub fn remote_find_phone() -> Result<(), String> {
    if !push("find", json!({})) {
        return Err("Telefona ulaşılamıyor".into());
    }
    crate::log::write("info", "telefonu bul");
    Ok(())
}

#[tauri::command]
pub fn remote_notes(notes: Value) {
    *PATCH_NOTES.lock().unwrap() = notes;
}

#[tauri::command]
pub fn remote_profile(profile: Value) {
    *PROFILE.lock().unwrap() = profile;
}

/// Telefondaki bildirime (WhatsApp, Telegram, Mesajlar…) RemoteInput üzerinden yanıt gönder
pub fn queue_reply(reply_key: String, text: String) -> Result<(), String> {
    if !RUNNING.load(Ordering::SeqCst) {
        return Err("Telefon köprüsü kapalı".into());
    }
    let reply_key = reply_key.trim().to_owned();
    let text = text.trim().to_owned();
    if reply_key.is_empty() || text.is_empty() {
        return Err("Yanıt boş".into());
    }
    let seq = push_reply(json!({ "replyKey": reply_key, "text": text, "at": now_ms() }));
    crate::log::write("info", &format!("telefon bildirim yanıtı kuyruğa eklendi: {reply_key}"));
    // Telefon zamanında almadıysa (kapalı, internetsiz) yanıt düşer, ada gönderilemediğini öğrenir
    thread::spawn(move || {
        thread::sleep(REPLY_EXPIRE);
        let mut guard = REPLIES.0.lock().unwrap();
        let Some(i) = guard.iter().position(|v| v["seq"].as_u64() == Some(seq)) else { return };
        let sent = guard.remove(i)["sent"].as_bool().unwrap_or(false);
        drop(guard);
        if !sent && reply_key != "test_ping" {
            reply_result(&reply_key, false, "Telefona ulaşılamadı, yanıt gönderilemedi");
        }
    });
    Ok(())
}

/// Kuyruğa sırasıyla ekler (en çok 30), bekleyen yoklamayı uyandırır
fn push_reply(mut item: Value) -> u64 {
    let (lock, cvar) = &REPLIES;
    let mut guard = lock.lock().unwrap();
    let seq = (now_ms() as u64).max(REPLY_SEQ.load(Ordering::SeqCst) + 1);
    REPLY_SEQ.store(seq, Ordering::SeqCst);
    item["seq"] = json!(seq);
    guard.push(item);
    if guard.len() > 30 {
        guard.remove(0);
    }
    cvar.notify_all();
    seq
}

/// Telefondaki yanıtın sonucu adaya: { replyKey, ok, error }
fn reply_result(key: &str, ok: bool, error: &str) {
    if !ok {
        crate::log::write("warn", &format!("telefon bildirim yanıtı gönderilemedi: {key} ({error})"));
    }
    if let Some(app) = APP.lock().unwrap().as_ref() {
        use tauri::Emitter;
        let _ = app.emit("nook://phone-reply-result", json!({ "replyKey": key, "ok": ok, "error": (!ok).then_some(error) }));
    }
}

#[tauri::command]
pub fn reply_notification(reply_key: String, text: String) -> Result<(), String> {
    queue_reply(reply_key, text)
}

/// Telefonda çalan arama: "decline" (reddet) ya da "mute" (zili kıs). Yanıtlarla aynı uzun-yoklamadan gider.
#[tauri::command]
pub fn phone_call_action(key: String, action: String) -> Result<(), String> {
    if !RUNNING.load(Ordering::SeqCst) {
        return Err("Telefon köprüsü kapalı".into());
    }
    if action != "decline" && action != "mute" {
        return Err("bilinmeyen eylem".into());
    }
    push_reply(json!({ "call": action, "key": key, "at": now_ms() }));
    crate::log::write("info", &format!("telefon araması: {action}"));
    Ok(())
}

/// Yeni anahtar: eşleşmiş telefon(lar) bağlantıyı kaybeder, QR yeniden okutulmalı.
#[tauri::command]
pub fn remote_reset() -> Info {
    let mut cfg = load();
    cfg.secret = new_secret();
    // Yeni eşleşen telefon eski sürüm de olabilir
    cfg.head_sig = false;
    store(cfg);
    SEEN.lock().unwrap().clear();
    crate::log::write("info", "telefon eşleşmesi sıfırlandı");
    remote_info()
}

// ---------------------------------------------------------------- Güç

#[cfg(windows)]
pub(crate) mod power {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LUID};
    use windows_sys::Win32::Security::{AdjustTokenPrivileges, LookupPrivilegeValueW, SE_PRIVILEGE_ENABLED, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY};
    use windows_sys::Win32::System::Shutdown::{ExitWindowsEx, EWX_FORCEIFHUNG, EWX_POWEROFF, EWX_REBOOT, EWX_SHUTDOWN, SHTDN_REASON_FLAG_PLANNED, SHTDN_REASON_MAJOR_OTHER};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    /// Kapatma yetkisi (SeShutdownPrivilege) işlem için açılmalı
    fn enable_shutdown_privilege() -> Result<(), String> {
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token) == 0 {
                return Err("yetki alınamadı".into());
            }
            let name: Vec<u16> = "SeShutdownPrivilege".encode_utf16().chain(Some(0)).collect();
            let mut luid = LUID { LowPart: 0, HighPart: 0 };
            let ok = LookupPrivilegeValueW(std::ptr::null(), name.as_ptr(), &mut luid) != 0 && {
                let tp = TOKEN_PRIVILEGES {
                    PrivilegeCount: 1,
                    Privileges: [windows_sys::Win32::Security::LUID_AND_ATTRIBUTES { Luid: luid, Attributes: SE_PRIVILEGE_ENABLED }],
                };
                AdjustTokenPrivileges(token, 0, &tp, 0, std::ptr::null_mut(), std::ptr::null_mut()) != 0
            };
            CloseHandle(token);
            if ok {
                Ok(())
            } else {
                Err("kapatma yetkisi yok".into())
            }
        }
    }

    pub fn exit(restart: bool) -> Result<(), String> {
        enable_shutdown_privilege()?;
        // Başında kimse yokken "uygulamalar kapanmayı engelliyor" ekranında sonsuza dek beklemesin: yanıt vermeyen
        // uygulamalar süre dolunca kapatılır
        let flags = (if restart { EWX_REBOOT } else { EWX_SHUTDOWN | EWX_POWEROFF }) | EWX_FORCEIFHUNG;
        if unsafe { ExitWindowsEx(flags, SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_FLAG_PLANNED) } == 0 {
            return Err("Windows kapatmayı reddetti".into());
        }
        Ok(())
    }

    pub fn sleep() -> Result<(), String> {
        if unsafe { windows_sys::Win32::System::Power::SetSuspendState(0, 0, 0) } == 0 {
            return Err("uyku moduna geçilemedi".into());
        }
        Ok(())
    }
}

#[cfg(not(windows))]
pub(crate) mod power {
    pub fn exit(_restart: bool) -> Result<(), String> {
        Err("yalnızca Windows".into())
    }
    pub fn sleep() -> Result<(), String> {
        Err("yalnızca Windows".into())
    }
}

// ---------------------------------------------------------------- Raf küçük resmi

/// Gezgin'in küçük resmi (Windows'un küçük resim önbelleğinden; dosyanın tamamı okunmaz) → JPEG
#[cfg(windows)]
mod thumb {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::UI::Shell::{IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_THUMBNAILONLY};

    pub fn jpeg(path: &str, size: u32) -> Option<Vec<u8>> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(path), None).ok()?;
            let factory: IShellItemImageFactory = item.cast().ok()?;
            let bmp = factory.GetImage(SIZE { cx: size as i32, cy: size as i32 }, SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK).ok()?;
            let mut meta = BITMAP::default();
            GetObjectW(bmp.into(), std::mem::size_of::<BITMAP>() as i32, Some((&mut meta as *mut BITMAP).cast()));
            let (w, h) = (meta.bmWidth, meta.bmHeight.abs());
            let mut info = BITMAPINFO::default();
            info.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let mut px = vec![0u8; (w.max(0) * h * 4) as usize];
            let dc = CreateCompatibleDC(None);
            let lines = GetDIBits(dc, bmp, 0, h as u32, Some(px.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
            let _ = DeleteDC(dc);
            let _ = DeleteObject(bmp.into());
            if w <= 0 || h <= 0 || w > u16::MAX as i32 || h > u16::MAX as i32 || lines != h {
                return None;
            }
            // BGRA (önceden çarpılmış alfa: siyah zemine konmuş gibi) → RGB
            let rgb: Vec<u8> = px.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect();
            crate::imaging::encode_jpeg(w as u16, h as u16, &rgb, 78)
        }
    }
}

#[cfg(not(windows))]
mod thumb {
    pub fn jpeg(_path: &str, _size: u32) -> Option<Vec<u8>> {
        None
    }
}

// ---------------------------------------------------------------- Ağ bilgisi

#[cfg(windows)]
mod net {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH};
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

    struct Adapter {
        ips: Vec<std::net::Ipv4Addr>,
        mac: Option<String>,
        guid: String,
        description: String,
        /// IF_TYPE_ETHERNET_CSMACD (Wi-Fi 71)
        wired: bool,
        /// Gerçek ağ kartı (kablolu ya da Wi-Fi) ve varsayılan ağ geçidi (modem) var
        physical: bool,
        /// Varsayılan ağ geçidi (modem)
        gateway: Option<std::net::Ipv4Addr>,
    }

    fn adapters() -> Vec<Adapter> {
        let mut out = Vec::new();
        unsafe {
            let mut size: u32 = 16 * 1024;
            let mut buf: Vec<u8>;
            loop {
                buf = vec![0u8; size as usize];
                let r = GetAdaptersAddresses(
                    AF_INET as u32,
                    GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_INCLUDE_GATEWAYS,
                    std::ptr::null(),
                    buf.as_mut_ptr().cast(),
                    &mut size,
                );
                if r == 111 {
                    continue; // ERROR_BUFFER_OVERFLOW: size büyütüldü
                }
                if r != 0 {
                    return out;
                }
                break;
            }
            let mut p = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
            while !p.is_null() {
                let a = &*p;
                if a.OperStatus == IfOperStatusUp {
                    let mut ips = Vec::new();
                    let mut u = a.FirstUnicastAddress;
                    while !u.is_null() {
                        let sa = (*u).Address.lpSockaddr;
                        if !sa.is_null() && (*sa).sa_family == AF_INET {
                            let sin = &*(sa as *const SOCKADDR_IN);
                            ips.push(std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.S_un.S_addr)));
                        }
                        u = (*u).Next;
                    }
                    let mac = (a.PhysicalAddressLength == 6).then(|| {
                        a.PhysicalAddress[..6].iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
                    });
                    let guid = if a.AdapterName.is_null() { String::new() } else { std::ffi::CStr::from_ptr(a.AdapterName as *const _).to_string_lossy().into_owned() };
                    let description = if a.Description.is_null() {
                        String::new()
                    } else {
                        let len = (0..).take_while(|&i| *a.Description.add(i) != 0).count();
                        String::from_utf16_lossy(std::slice::from_raw_parts(a.Description, len))
                    };
                    let physical = (a.IfType == 6 || a.IfType == 71) && !a.FirstGatewayAddress.is_null();
                    let mut gateway = None;
                    let mut g = a.FirstGatewayAddress;
                    while !g.is_null() && gateway.is_none() {
                        let sa = (*g).Address.lpSockaddr;
                        if !sa.is_null() && (*sa).sa_family == AF_INET {
                            let sin = &*(sa as *const SOCKADDR_IN);
                            gateway = Some(std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.S_un.S_addr)));
                        }
                        g = (*g).Next;
                    }
                    out.push(Adapter { ips, mac, guid, description, wired: a.IfType == 6, physical, gateway });
                }
                p = a.Next;
            }
        }
        out
    }

    /// Telefonun bağlanabileceği adresler: önce Tailscale (100.64/10), sonra yerel ağ
    pub fn addresses() -> Vec<String> {
        let mut ts = Vec::new();
        let mut lan = Vec::new();
        for a in adapters() {
            for ip in a.ips {
                let o = ip.octets();
                if o[0] == 100 && (o[1] & 0xC0) == 64 {
                    ts.push(ip.to_string());
                } else if ip.is_private() && !ip.is_link_local() {
                    lan.push(ip.to_string());
                }
            }
        }
        // İnternete çıkan arayüz yerel ağda başa (sanal ağ bağdaştırıcıları sona)
        if let Some(main) = crate::disks::local_ip() {
            if let Some(i) = lan.iter().position(|x| *x == main) {
                let m = lan.remove(i);
                lan.insert(0, m);
            }
        }
        ts.extend(lan);
        ts
    }

    /// Evdeki modeme bağlı ağ kartı. İnternete çıkan arayüz bir VPN'se (ya da Tailscale çıkış düğümü)
    /// onun yerine modeme bağlı gerçek kart seçilir; Wake-on-LAN ve modem ayarı ona göre yapılır
    fn primary() -> Option<Adapter> {
        let main: Option<std::net::Ipv4Addr> = crate::disks::local_ip().and_then(|s| s.parse().ok());
        let mut all: Vec<Adapter> = adapters().into_iter().filter(|a| a.ips.iter().any(|ip| ip.is_private() && !ip.is_link_local())).collect();
        if let Some(i) = all.iter().position(|a| a.physical && main.is_some_and(|m| a.ips.contains(&m))) {
            return Some(all.swap_remove(i));
        }
        // Kablolu kart Wi-Fi'den önce
        all.sort_by_key(|a| !a.wired);
        all.into_iter().find(|a| a.physical)
    }

    /// Wake-on-LAN için modeme bağlı ağ kartının MAC adresi
    pub fn primary_mac() -> Option<String> {
        primary()?.mac
    }

    /// Modeme bağlı ağ kartı (Wake-on-LAN hazırlığı wol.rs, modem ayarı outside.rs)
    pub fn primary_adapter() -> Option<super::PrimaryAdapter> {
        let a = primary()?;
        let ip = a.ips.iter().copied().find(|ip| ip.is_private() && !ip.is_link_local())?;
        Some(super::PrimaryAdapter { guid: a.guid, description: a.description, wired: a.wired, ip, gateway: a.gateway })
    }
}

#[cfg(not(windows))]
mod net {
    pub fn addresses() -> Vec<String> {
        crate::disks::local_ip().into_iter().collect()
    }
    pub fn primary_mac() -> Option<String> {
        None
    }
    pub fn primary_adapter() -> Option<super::PrimaryAdapter> {
        None
    }
}

/// Yerel ağ adresi: modeme bağlı kartınki, bulunamazsa internete çıkan arayüzünki
pub fn lan_ip() -> Option<std::net::Ipv4Addr> {
    primary_adapter().map(|a| a.ip).or_else(|| crate::disks::local_ip()?.parse().ok())
}

pub struct PrimaryAdapter {
    pub guid: String,
    pub description: String,
    pub wired: bool,
    pub ip: std::net::Ipv4Addr,
    pub gateway: Option<std::net::Ipv4Addr>,
}

pub use net::{addresses, primary_adapter, primary_mac};

#[cfg(test)]
mod tests {
    /// Telefonun WebCrypto ile ürettiği imzayla birebir aynı olmalı
    #[test]
    fn signature_matches_phone() {
        let sig = super::signature("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", 1_700_000_000_000, "POST", "/v1/power", br#"{"action":"lock"}"#).unwrap();
        assert_eq!(sig, "db1491f09d376ffe5bfa5328f1e7e36a3f3a43c558bf1ba702df30a1c245462d");
    }

    #[test]
    fn pair_url_has_hosts_port_key() {
        let cfg = super::Config { enabled: true, secret: "k".repeat(43), ..Default::default() };
        let url = super::pair_url(&cfg, &["100.64.1.2".into(), "192.168.1.5".into()], Some("AA:BB:CC:DD:EE:FF"));
        assert!(url.starts_with("nook://pair?v=1&n="));
        assert!(url.contains("&h=100.64.1.2,192.168.1.5&p=47391&k="));
    }
}
