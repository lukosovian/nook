//! Bağlantı durumu (3 sn'de bir):
//!  - İnternet koptu / geri geldi → olay kartı + "nook://online"
//!  - Bluetooth cihazı bağlandı / ayrıldı (kulaklık, gamepad…) → olay kartı

use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::system::emit_event;

const POLL: Duration = Duration::from_secs(3);
/// Kısa kesintilerde (Wi-Fi ağ değiştirirken) kart çıkmasın: art arda bu kadar tur çevrimdışı olmalı.
const OFFLINE_AFTER: u8 = 2;

static ONLINE: AtomicBool = AtomicBool::new(true);

/// Webview hazır olunca son durumu sorar.
#[tauri::command]
pub fn online_state() -> bool {
    ONLINE.load(Ordering::Relaxed)
}

/// Bağlantı geri gelince kısa ping (ICMP, 1.1.1.1); ms, yanıt yoksa `None`
#[tauri::command]
pub async fn net_ping() -> Option<u32> {
    tauri::async_runtime::spawn_blocking(imp::ping).await.ok().flatten()
}

pub fn spawn(app: AppHandle) {
    thread::Builder::new()
        .name("nook-net".into())
        .spawn(move || {
            let mut online = imp::online();
            ONLINE.store(online, Ordering::Relaxed);
            let mut misses = 0u8;
            let mut bt_prev = imp::bluetooth_connected();
            loop {
                thread::sleep(POLL);

                let now = imp::online();
                misses = if now { 0 } else { misses.saturating_add(1) };
                let settled = if now { true } else if misses >= OFFLINE_AFTER { false } else { online };
                if settled != online {
                    online = settled;
                    ONLINE.store(online, Ordering::Relaxed);
                    let _ = app.emit("nook://online", online);
                    if online {
                        emit_event(&app, "online", "İnternet geri geldi", "Bağlantı tamam");
                    } else {
                        emit_event(&app, "offline", "İnternet koptu", "Bağlantı yok");
                    }
                }

                let bt = imp::bluetooth_connected();
                for name in bt.difference(&bt_prev) {
                    emit_event(&app, "bt-in", "Bluetooth bağlandı", name.clone());
                }
                for name in bt_prev.difference(&bt) {
                    emit_event(&app, "bt-out", "Bluetooth ayrıldı", name.clone());
                }
                bt_prev = bt;
            }
        })
        .expect("net thread başlatılamadı");
}

#[cfg(windows)]
mod imp {
    use std::collections::HashSet;

    use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
    use windows_sys::Win32::Devices::Bluetooth::{
        BluetoothFindDeviceClose, BluetoothFindFirstDevice, BluetoothFindNextDevice, BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS,
    };

    pub fn online() -> bool {
        NetworkInformation::GetInternetConnectionProfile()
            .and_then(|p| p.GetNetworkConnectivityLevel())
            .is_ok_and(|l| l == NetworkConnectivityLevel::InternetAccess)
    }

    /// Eşleşmiş ve şu an bağlı klasik Bluetooth cihazlarının adları (tarama yapmadan).
    pub fn bluetooth_connected() -> HashSet<String> {
        let mut out = HashSet::new();
        unsafe {
            let params = BLUETOOTH_DEVICE_SEARCH_PARAMS {
                dwSize: std::mem::size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
                fReturnAuthenticated: 1,
                fReturnRemembered: 1,
                fReturnUnknown: 0,
                fReturnConnected: 1,
                fIssueInquiry: 0,
                cTimeoutMultiplier: 0,
                hRadio: std::ptr::null_mut(),
            };
            let mut info: BLUETOOTH_DEVICE_INFO = std::mem::zeroed();
            info.dwSize = std::mem::size_of::<BLUETOOTH_DEVICE_INFO>() as u32;
            let find = BluetoothFindFirstDevice(&params, &mut info);
            if find.is_null() {
                return out;
            }
            loop {
                if info.fConnected != 0 {
                    let len = info.szName.iter().position(|&c| c == 0).unwrap_or(info.szName.len());
                    let name = String::from_utf16_lossy(&info.szName[..len]);
                    if !name.is_empty() {
                        out.insert(name);
                    }
                }
                info = std::mem::zeroed();
                info.dwSize = std::mem::size_of::<BLUETOOTH_DEVICE_INFO>() as u32;
                if BluetoothFindNextDevice(find, &mut info) == 0 {
                    break;
                }
            }
            BluetoothFindDeviceClose(find);
        }
        out
    }

    pub fn ping() -> Option<u32> {
        use windows_sys::Win32::NetworkManagement::IpHelper::{IcmpCloseHandle, IcmpCreateFile, IcmpSendEcho, ICMP_ECHO_REPLY};
        unsafe {
            let h = IcmpCreateFile();
            if h.is_null() || h == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
                return None;
            }
            // 1.1.1.1 (ağ bayt sırası)
            let dest = u32::from_ne_bytes([1, 1, 1, 1]);
            let data = [0u8; 32];
            let mut reply = vec![0u8; std::mem::size_of::<ICMP_ECHO_REPLY>() + data.len() + 8];
            let n = IcmpSendEcho(h, dest, data.as_ptr() as *const _, data.len() as u16, std::ptr::null(), reply.as_mut_ptr() as *mut _, reply.len() as u32, 1500);
            IcmpCloseHandle(h);
            if n == 0 {
                return None;
            }
            let r = std::ptr::read_unaligned(reply.as_ptr() as *const ICMP_ECHO_REPLY);
            (r.Status == 0).then_some(r.RoundTripTime)
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::collections::HashSet;
    pub fn online() -> bool {
        true
    }
    pub fn bluetooth_connected() -> HashSet<String> {
        HashSet::new()
    }
    pub fn ping() -> Option<u32> {
        None
    }
}
