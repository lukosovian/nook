//! Pencere düzenleri: açık uygulama pencerelerinin yerini kaydet, sonra tek tıkla geri koy.
//! Kayıt frontend'de durur (ad, pencereler); burası yalnızca okur ve taşır.
//! Her pencere: exe yolu, başlık, ekran (aygıt adı) ve o ekranın çalışma alanına göre konumu.
//! Geri koyarken açık olan pencereler exe'den (varsa aynı başlıktan) bulunur; açık olmayanlar raporlanır.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WinEntry {
    pub exe: String,
    pub title: String,
    /// Ekranın aygıt adı (\\.\DISPLAY1); bulunamazsa ana ekran
    pub monitor: String,
    /// Ekranın çalışma alanının sol üstüne göre (fiziksel px)
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub max: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub moved: u32,
    /// Açık olmadığı için yerleştirilemeyen uygulamalar (exe adı, tekrarsız)
    pub missing: Vec<String>,
}

#[tauri::command]
pub fn layout_capture() -> Vec<WinEntry> {
    imp::capture()
}

#[tauri::command]
pub fn layout_restore(entries: Vec<WinEntry>) -> RestoreReport {
    imp::restore(&entries)
}

#[cfg(windows)]
mod imp {
    use super::{RestoreReport, WinEntry};
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, MonitorFromWindow, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed, SetWindowPos,
        ShowWindow, GWL_EXSTYLE, GW_OWNER, SWP_NOACTIVATE, SWP_NOZORDER, SW_MAXIMIZE, SW_RESTORE, WS_EX_TOOLWINDOW,
    };

    /// Masaüstü, görev çubuğu ve kabuk pencereleri kaydedilmez
    const SHELL: &[&str] = &["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow", "XamlExplorerHostIslandWindow"];

    struct Win {
        hwnd: HWND,
        exe: String,
        title: String,
    }

    fn text(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) }.max(0) as usize;
        String::from_utf16_lossy(&buf[..n])
    }

    fn class_of(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) }.max(0) as usize;
        String::from_utf16_lossy(&buf[..n])
    }

    fn exe_of(hwnd: HWND) -> Option<(u32, String)> {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid == 0 {
            return None;
        }
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut n) != 0;
            windows_sys::Win32::Foundation::CloseHandle(h);
            ok.then(|| (pid, String::from_utf16_lossy(&buf[..n as usize])))
        }
    }

    fn cloaked(hwnd: HWND) -> bool {
        let mut v = 0u32;
        let ok = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED as u32, &mut v as *mut u32 as *mut _, 4) };
        ok == 0 && v != 0
    }

    /// Görev çubuğunda görünen, küçültülmemiş üst düzey uygulama pencereleri (Nook'unkiler hariç)
    fn windows(include_minimized: bool) -> Vec<Win> {
        unsafe extern "system" fn each(hwnd: HWND, lp: LPARAM) -> BOOL {
            let out = &mut *(lp as *mut Vec<HWND>);
            out.push(hwnd);
            1
        }
        let mut all: Vec<HWND> = Vec::new();
        unsafe { EnumWindows(Some(each), &mut all as *mut _ as LPARAM) };
        let me = std::process::id();
        all.into_iter()
            .filter_map(|hwnd| unsafe {
                if IsWindowVisible(hwnd) == 0 || cloaked(hwnd) || !GetWindow(hwnd, GW_OWNER).is_null() {
                    return None;
                }
                if (!include_minimized && IsIconic(hwnd) != 0) || GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0 {
                    return None;
                }
                let title = text(hwnd);
                if title.trim().is_empty() || SHELL.contains(&class_of(hwnd).as_str()) {
                    return None;
                }
                let (pid, exe) = exe_of(hwnd)?;
                (pid != me).then_some(Win { hwnd, exe, title })
            })
            .collect()
    }

    fn monitor_info(m: HMONITOR) -> Option<(String, RECT)> {
        let mut mi: MONITORINFOEXW = unsafe { std::mem::zeroed() };
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if unsafe { GetMonitorInfoW(m, &mut mi as *mut MONITORINFOEXW as *mut MONITORINFO) } == 0 {
            return None;
        }
        let n = mi.szDevice.iter().position(|&c| c == 0).unwrap_or(mi.szDevice.len());
        Some((String::from_utf16_lossy(&mi.szDevice[..n]), mi.monitorInfo.rcWork))
    }

    /// Bütün ekranlar: (aygıt adı, çalışma alanı, ana ekran mı)
    fn monitors() -> Vec<(String, RECT, bool)> {
        unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, lp: LPARAM) -> BOOL {
            let out = &mut *(lp as *mut Vec<HMONITOR>);
            out.push(m);
            1
        }
        let mut list: Vec<HMONITOR> = Vec::new();
        unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(each), &mut list as *mut _ as LPARAM) };
        list.into_iter()
            .filter_map(|m| {
                let mut mi: MONITORINFO = unsafe { std::mem::zeroed() };
                mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                let primary = unsafe { GetMonitorInfoW(m, &mut mi) } != 0 && mi.dwFlags & 1 != 0;
                monitor_info(m).map(|(name, work)| (name, work, primary))
            })
            .collect()
    }

    pub fn capture() -> Vec<WinEntry> {
        windows(false)
            .into_iter()
            .filter_map(|w| {
                let mut r: RECT = unsafe { std::mem::zeroed() };
                if unsafe { GetWindowRect(w.hwnd, &mut r) } == 0 || r.right - r.left < 120 || r.bottom - r.top < 80 {
                    return None;
                }
                let (monitor, work) = monitor_info(unsafe { MonitorFromWindow(w.hwnd, MONITOR_DEFAULTTONEAREST) })?;
                Some(WinEntry {
                    exe: w.exe,
                    title: w.title,
                    monitor,
                    x: r.left - work.left,
                    y: r.top - work.top,
                    w: r.right - r.left,
                    h: r.bottom - r.top,
                    max: unsafe { IsZoomed(w.hwnd) } != 0,
                })
            })
            .collect()
    }

    pub fn restore(entries: &[WinEntry]) -> RestoreReport {
        let mut open = windows(true);
        let screens = monitors();
        let mut moved = 0u32;
        let mut missing: Vec<String> = Vec::new();
        for e in entries {
            // Önce aynı başlık, yoksa aynı uygulamanın sıradaki penceresi
            let same = |w: &Win| w.exe.eq_ignore_ascii_case(&e.exe);
            let pick = open.iter().position(|w| same(w) && w.title == e.title).or_else(|| open.iter().position(|w| same(w)));
            let Some(i) = pick else {
                let name = std::path::Path::new(&e.exe).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| e.exe.clone());
                if !missing.contains(&name) {
                    missing.push(name);
                }
                continue;
            };
            let w = open.swap_remove(i);
            let Some((_, work, _)) = screens.iter().find(|(n, _, _)| *n == e.monitor).or_else(|| screens.iter().find(|s| s.2)).or(screens.first()) else {
                continue;
            };
            // Çalışma alanından taşmasın (ekran küçülmüş ya da çözünürlük değişmiş olabilir)
            let (ww, wh) = (work.right - work.left, work.bottom - work.top);
            let w_ = e.w.min(ww);
            let h_ = e.h.min(wh);
            let x = work.left + e.x.clamp(-8, (ww - w_).max(0) + 8);
            let y = work.top + e.y.clamp(0, (wh - h_).max(0) + 8);
            unsafe {
                if IsIconic(w.hwnd) != 0 || IsZoomed(w.hwnd) != 0 {
                    ShowWindow(w.hwnd, SW_RESTORE);
                }
                let ok = SetWindowPos(w.hwnd, std::ptr::null_mut(), x, y, w_, h_, SWP_NOZORDER | SWP_NOACTIVATE) != 0;
                if e.max {
                    ShowWindow(w.hwnd, SW_MAXIMIZE);
                }
                if ok {
                    moved += 1;
                }
            }
        }
        RestoreReport { moved, missing }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::{RestoreReport, WinEntry};
    pub fn capture() -> Vec<WinEntry> {
        Vec::new()
    }
    pub fn restore(_: &[WinEntry]) -> RestoreReport {
        RestoreReport { moved: 0, missing: Vec::new() }
    }
}
