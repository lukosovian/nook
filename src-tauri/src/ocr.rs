//! Ekrandan yazı kopyala: kısayola basınca imlecin olduğu ekran dondurulup karartılır, sürüklenen
//! dikdörtgendeki yazı Windows'un kendi OCR'ı (Windows.Media.Ocr) ile bilgisayarda okunur ve panoya yazılır.
//! Seçim penceresi yerel bir Win32 penceresi (WebView açılmasını beklemez); Esc ya da sağ tık vazgeçer.
//! Sonuç imlecin olduğu ekrandaki adaya "nook://ocr" ile gider (boş metin = yazı bulunamadı).

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter};
use tauri_plugin_clipboard_manager::ClipboardExt;

/// Seçim açıkken kısayola yeniden basılırsa ikinci pencere açılmasın
static BUSY: AtomicBool = AtomicBool::new(false);

pub fn start(app: &AppHandle) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let read = imp::select_and_read();
        BUSY.store(false, Ordering::SeqCst);
        // Vazgeçildi
        let Some(read) = read else { return };
        let text = match read {
            Ok(t) => t.trim().to_owned(),
            Err(e) => {
                crate::log::write("warn", &format!("ekrandan yazı: {e}"));
                String::new()
            }
        };
        crate::log::write("info", &format!("ekrandan yazı: {} karakter", text.chars().count()));
        if !text.is_empty() {
            let _ = app.clipboard().write_text(text.clone());
        }
        let _ = app.emit_to(crate::shortcut::target(&app).as_str(), "nook://ocr", text);
    });
}

#[cfg(windows)]
mod imp {
    use std::cell::RefCell;
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateDIBSection, CreatePen, DeleteDC, DeleteObject, EndPaint, GetDC,
        GetMonitorInfoW, GetStockObject, InvalidateRect, MonitorFromPoint, Rectangle, ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE, HBITMAP, HDC, MONITORINFO, MONITOR_DEFAULTTONEAREST, NULL_BRUSH,
        PAINTSTRUCT, PS_SOLID, SRCCOPY,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture, VK_ESCAPE};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos, GetMessageW, LoadCursorW, PostQuitMessage,
        RegisterClassW, SetForegroundWindow, ShowWindow, TranslateMessage, IDC_CROSS, MSG, SW_SHOW, WM_DESTROY, WM_ERASEBKGND, WM_KEYDOWN,
        WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_PAINT, WM_RBUTTONUP, WNDCLASSW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    /// Seçim penceresinin durumu (pencere kendi iş parçacığında, tek seferlik)
    struct Sel {
        bright: HDC,
        dark: HDC,
        w: i32,
        h: i32,
        from: Option<POINT>,
        to: POINT,
        /// Bırakılan dikdörtgen; None = vazgeçildi
        done: Option<RECT>,
    }

    impl Sel {
        fn rect(&self) -> Option<RECT> {
            let a = self.from?;
            let b = self.to;
            Some(RECT { left: a.x.min(b.x).max(0), top: a.y.min(b.y).max(0), right: a.x.max(b.x).min(self.w), bottom: a.y.max(b.y).min(self.h) })
        }
    }

    thread_local! {
        static SEL: RefCell<Option<Sel>> = const { RefCell::new(None) };
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    /// Yukarıdan aşağı 32 bit DIB'i olan bir bellek DC'si; pikseller (BGRA) içine kopyalanır
    unsafe fn dib_dc(screen: HDC, w: i32, h: i32, px: Option<&[u8]>) -> (HDC, HBITMAP, *mut u8) {
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..std::mem::zeroed()
        };
        let mut bits: *mut std::ffi::c_void = null_mut();
        let bmp = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if let (Some(px), false) = (px, bits.is_null()) {
            std::ptr::copy_nonoverlapping(px.as_ptr(), bits.cast::<u8>(), px.len().min((w * h * 4) as usize));
        }
        let dc = CreateCompatibleDC(screen);
        SelectObject(dc, bmp);
        (dc, bmp, bits.cast())
    }

    /// Ekranı dondur, seçimi bekle, seçilen bölgeyi oku. None = vazgeçildi.
    pub fn select_and_read() -> Option<Result<String, String>> {
        unsafe {
            let mut pt = POINT { x: 0, y: 0 };
            GetCursorPos(&mut pt);
            let mut mi: MONITORINFO = std::mem::zeroed();
            mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST), &mut mi) == 0 {
                return Some(Err("ekran bulunamadı".into()));
            }
            let m = mi.rcMonitor;
            let (x, y, w, h) = (m.left, m.top, m.right - m.left, m.bottom - m.top);
            // Donmuş görüntü: tam çözünürlükte (ölçek yok)
            let Some((cw, ch, rgb)) = crate::imaging::capture_rect_rgb((x, y, w, h), u32::MAX) else {
                return Some(Err("ekran görüntüsü alınamadı".into()));
            };
            let (w, h) = (cw as i32, ch as i32);
            let mut bright = Vec::with_capacity(rgb.len() / 3 * 4);
            let mut dark = Vec::with_capacity(rgb.len() / 3 * 4);
            for p in rgb.chunks_exact(3) {
                bright.extend_from_slice(&[p[2], p[1], p[0], 255]);
                dark.extend_from_slice(&[p[2] / 5 * 2, p[1] / 5 * 2, p[0] / 5 * 2, 255]);
            }
            drop(rgb);

            let screen = GetDC(null_mut());
            let (bright_dc, bright_bmp, _) = dib_dc(screen, w, h, Some(&bright));
            let (dark_dc, dark_bmp, _) = dib_dc(screen, w, h, Some(&dark));
            drop((bright, dark));
            SEL.with(|s| *s.borrow_mut() = Some(Sel { bright: bright_dc, dark: dark_dc, w, h, from: None, to: pt, done: None }));

            let hinst = GetModuleHandleW(null());
            let class = wide("NookOcrSelect");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(proc_),
                hInstance: hinst,
                hCursor: LoadCursorW(null_mut(), IDC_CROSS),
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            // İkinci seferde sınıf zaten kayıtlı; hata önemsiz
            RegisterClassW(&wc);
            let hwnd = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW, class.as_ptr(), null(), WS_POPUP, x, y, w, h, null_mut(), null_mut(), hinst, null());
            let mut picked = None;
            if !hwnd.is_null() {
                ShowWindow(hwnd, SW_SHOW);
                SetForegroundWindow(hwnd);
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                picked = SEL.with(|s| s.borrow().as_ref().and_then(|s| s.done));
            }

            // Seçilen bölge OCR'ın sevdiği boya getirilir: küçük yazı 2 kat büyür, dev bölge sınıra iner
            let out = picked.map(|r| {
                let (rw, rh) = (r.right - r.left, r.bottom - r.top);
                let limit = windows::Media::Ocr::OcrEngine::MaxImageDimension().unwrap_or(2600) as f64;
                let scale = (limit / rw.max(rh) as f64).min(2.0);
                let (tw, th) = (((rw as f64) * scale).floor().max(1.0) as i32, ((rh as f64) * scale).floor().max(1.0) as i32);
                let (dc, bmp, bits) = dib_dc(screen, tw, th, None);
                SetStretchBltMode(dc, HALFTONE);
                StretchBlt(dc, 0, 0, tw, th, bright_dc, r.left, r.top, rw, rh, SRCCOPY);
                let mut px = if bits.is_null() { Vec::new() } else { std::slice::from_raw_parts(bits, (tw * th * 4) as usize).to_vec() };
                DeleteDC(dc);
                DeleteObject(bmp);
                for p in px.chunks_exact_mut(4) {
                    p[3] = 255;
                }
                recognize(tw, th, px).map_err(|e| e.message())
            });

            SEL.with(|s| *s.borrow_mut() = None);
            DeleteDC(bright_dc);
            DeleteDC(dark_dc);
            DeleteObject(bright_bmp);
            DeleteObject(dark_bmp);
            ReleaseDC(null_mut(), screen);
            out
        }
    }

    fn recognize(w: i32, h: i32, bgra: Vec<u8>) -> windows::core::Result<String> {
        use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
        use windows::Media::Ocr::OcrEngine;
        use windows::Storage::Streams::DataWriter;
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        // Kullanıcının dilleri; OCR paketi yoksa yüklü ilk OCR dili
        let engine = match OcrEngine::TryCreateFromUserProfileLanguages() {
            Ok(e) => e,
            Err(_) => OcrEngine::TryCreateFromLanguage(&OcrEngine::AvailableRecognizerLanguages()?.GetAt(0)?)?,
        };
        let writer = DataWriter::new()?;
        writer.WriteBytes(&bgra)?;
        let bmp = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Bgra8, w, h, BitmapAlphaMode::Premultiplied)?;
        let lines = engine.RecognizeAsync(&bmp)?.join()?.Lines()?;
        let mut out = Vec::new();
        for i in 0..lines.Size()? {
            out.push(lines.GetAt(i)?.Text()?.to_string());
        }
        Ok(out.join("\n"))
    }

    unsafe fn paint(hdc: HDC, s: &Sel) {
        let back = CreateCompatibleDC(hdc);
        let bmp = CreateCompatibleBitmap(hdc, s.w, s.h);
        let old = SelectObject(back, bmp);
        BitBlt(back, 0, 0, s.w, s.h, s.dark, 0, 0, SRCCOPY);
        if let Some(r) = s.rect() {
            BitBlt(back, r.left, r.top, r.right - r.left, r.bottom - r.top, s.bright, r.left, r.top, SRCCOPY);
            let pen = CreatePen(PS_SOLID, 2, 0x00FF_FFFF);
            let op = SelectObject(back, pen);
            let ob = SelectObject(back, GetStockObject(NULL_BRUSH));
            Rectangle(back, r.left - 1, r.top - 1, r.right + 1, r.bottom + 1);
            SelectObject(back, ob);
            SelectObject(back, op);
            DeleteObject(pen);
        }
        BitBlt(hdc, 0, 0, s.w, s.h, back, 0, 0, SRCCOPY);
        SelectObject(back, old);
        DeleteObject(bmp);
        DeleteDC(back);
    }

    fn point(lp: LPARAM) -> POINT {
        POINT { x: (lp & 0xFFFF) as u16 as i16 as i32, y: ((lp >> 16) & 0xFFFF) as u16 as i16 as i32 }
    }

    unsafe extern "system" fn proc_(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match msg {
            WM_PAINT => {
                let mut ps: PAINTSTRUCT = std::mem::zeroed();
                let hdc = BeginPaint(hwnd, &mut ps);
                SEL.with(|s| {
                    if let Some(s) = s.borrow().as_ref() {
                        paint(hdc, s);
                    }
                });
                EndPaint(hwnd, &ps);
                0
            }
            WM_ERASEBKGND => 1,
            WM_LBUTTONDOWN => {
                SEL.with(|s| {
                    if let Some(s) = s.borrow_mut().as_mut() {
                        s.from = Some(point(lp));
                        s.to = point(lp);
                    }
                });
                SetCapture(hwnd);
                0
            }
            WM_MOUSEMOVE => {
                let moved = SEL.with(|s| match s.borrow_mut().as_mut() {
                    Some(s) if s.from.is_some() => {
                        s.to = point(lp);
                        true
                    }
                    _ => false,
                });
                if moved {
                    InvalidateRect(hwnd, null(), 0);
                }
                0
            }
            WM_LBUTTONUP => {
                SEL.with(|s| {
                    if let Some(s) = s.borrow_mut().as_mut() {
                        s.to = point(lp);
                        // Sürüklemeden tıklamak vazgeçmek sayılır
                        s.done = s.rect().filter(|r| r.right - r.left >= 4 && r.bottom - r.top >= 4);
                    }
                });
                ReleaseCapture();
                DestroyWindow(hwnd);
                0
            }
            WM_RBUTTONUP => {
                DestroyWindow(hwnd);
                0
            }
            WM_KEYDOWN if wp == VK_ESCAPE as usize => {
                DestroyWindow(hwnd);
                0
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wp, lp),
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn select_and_read() -> Option<Result<String, String>> {
        None
    }
}
