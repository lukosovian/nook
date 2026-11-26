mod alarm;
mod archive;
mod argus;
mod audio;
mod battery;
mod brightness;
mod buddy;
mod claude;
pub mod claude_hook;
mod clipboard;
mod commands;
mod control;
mod disks;
mod downloads;
mod focus;
mod fullscreen;
mod hum;
mod imaging;
mod log;
mod lukonnect;
mod media;
mod mixer;
mod net;
mod notify;
mod ocr;
pub mod outside;
mod powertimer;
mod privacy;
mod quick;
mod remote;
mod share;
mod shell;
mod shield;
mod shortcut;
mod song_toast;
mod state;
mod studio;
mod system;
mod tracker;
mod verify;
mod voice;
mod wake;
mod whatsapp;
mod stt;
mod window;
mod winlayout;
pub mod wol;

use std::sync::Arc;

use state::Shared;
use tauri::{Manager, RunEvent, WindowEvent};

pub fn run() {
    log::install_panic_hook();
    tauri::Builder::default()
        // Windows'taki bölge (ör. "TR"): ilk açılışta dil seçimi için; İngilizce Windows + Türkiye bölgesi → Türkçe
        .append_invoke_initialization_script(format!("window.__NOOK_REGION__={:?};", system_region()))
        // İkinci kez açılırsa (örn. başlangıçta + elle) yeni bir kopya başlatma.
        .plugin(tauri_plugin_single_instance::init(|_app, _args, _cwd| {}))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(Shared::default()))
        // Sağ tık › Yenile: sayfa baştan yüklenir ama Rust'taki durum eskisi gibi kalıyordu (zorla tıklanabilir,
        // açık adanın tıklama alanı, büyütülmüş pencere). Pencere tıklamaları ve odağı tutup donmuş gibi
        // görünüyordu. Yükleme başlarken o adanın durumunu sıfırla; yeni sayfa kendi durumunu bildirir.
        .on_page_load(|webview, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Started {
                return;
            }
            let label = webview.label();
            if !label.starts_with(window::ISLAND) {
                return;
            }
            let app = webview.app_handle();
            let shared = app.state::<Arc<Shared>>().inner().clone();
            let was_forced = shared.forced.lock().unwrap().remove(label);
            shared.set_hit(label, state::Rect::default(), None);
            if let Some(win) = app.get_webview_window(label) {
                let _ = win.set_ignore_cursor_events(true);
                if label == window::ISLAND && window::css_width_of(label) != window::WIN_W {
                    let _ = window::resize_island(&win, window::WIN_W, window::WIN_H);
                }
                window::clear_background(&win);
                window::apply_zoom(&win);
            }
            if was_forced {
                focus::release(&shared);
            }
            // Ana ada yeniden yüklendi (Yenile, WebView çökmesi): eski sayfanın açık bıraktığı alarm sesi,
            // mikrofon kaydı ve Hum dinlemesi takılı kalmasın
            if label == window::ISLAND {
                alarm::reset(app, &shared);
                hum::hum_watching(false);
                std::thread::spawn(|| {
                    let _ = voice::stop();
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::set_hit_rect,
            notify::notify_status,
            verify::verify_windows_user,
            commands::set_interactive,
            commands::release_focus,
            commands::paste_previous,
            commands::set_gate,
            commands::apply_settings,
            commands::list_monitors,
            commands::set_window_size,
            studio::open_studio,
            fullscreen::foreground_app,
            tracker::mouse_travel,
            powertimer::power_timer_get,
            powertimer::power_timer_set,
            studio::studio_take_section,
            commands::clear_background,
            commands::island_drag,
            clipboard::clipboard_clear_if,
            clipboard::clipboard_clear,
            clipboard::clipboard_write_image,
            clipboard::clipboard_write_files,
            clipboard::clipboard_prune,
            shell::open_with,
            shell::save_text,
            shell::fetch_text,
            disks::system_disks,
            disks::disk_health,
            disks::disk_eject,
            disks::local_ip,
            disks::speed_test,
            system::stats_watch,
            quick::quick_input,
            mixer::mixer_output,
            shield::shield_off,
            shield::shield_on,
            shield::shield_state,
            shield::shield_set,
            shield::system_uptime,
            argus::side_card,
            buddy::perch_start,
            buddy::perch_stop,
            buddy::guard_alert,
            archive::archive_list,
            archive::archive_extract,
            argus::argus_snapshot,
            argus::argus_mark,
            argus::argus_add_song,
            argus::argus_progress,
            argus::argus_tmdb_search,
            argus::argus_tmdb_add,
            argus::argus_card,
            argus::argus_stingers,
            argus::argus_unmark,
            argus::argus_rate,
            song_toast::song_toast,
            song_toast::song_toast_take,
            argus::argus_open,
            argus::argus_install,
            argus::argus_check_dir,
            commands::inspect_paths,
            commands::drag_icon_path,
            commands::set_wallpaper,
            shell::open_path,
            shell::reveal_path,
            shell::list_apps,
            shell::music_find,
            media::media_control,
            media::media_seek,
            media::media_resync,
            quick::quick_state,
            quick::quick_set,
            quick::quick_action,
            quick::quick_volume,
            quick::quick_output,
            mixer::mixer_list,
            mixer::mixer_set,
            brightness::brightness_get,
            brightness::brightness_set,
            alarm::alarm_ring,
            alarm::alarm_next,
            imaging::file_icon,
            imaging::capture_screen,
            voice::voice_start,
            voice::voice_stop,
            wake::wake_config,
            wake::wake_status,
            wake::wake_enroll,
            wake::wake_enroll_reset,
            wake::wake_enroll_save,
            wake::wake_forget,
            stt::stt_status,
            stt::stt_download,
            stt::stt_delete,
            stt::stt_preload,
            stt::stt_transcribe,
            hum::hum_listen,
            hum::hum_cancel,
            hum::hum_watching,
            net::online_state,
            net::net_ping,
            battery::battery_health,
            winlayout::layout_capture,
            winlayout::layout_restore,
            log::log_line,
            log::recent_logs,
            log::log_dir,
            shortcut::shortcut_failures,
            claude::claude_decide,
            claude::claude_setup,
            claude::claude_connect,
            claude::claude_status_wrap,
            claude::claude_disconnect,
            remote::remote_info,
            remote::remote_set,
            remote::remote_enabled,
            remote::remote_reset,
            remote::remote_control_set,
            remote::remote_test_notification,
            remote::remote_profile,
            remote::remote_notes,
            remote::remote_mirror,
            remote::reply_notification,
            remote::phone_call_action,
            remote::remote_phone,
            remote::remote_push_clip,
            remote::remote_find_phone,
            whatsapp::wa_state,
            whatsapp::wa_connect,
            whatsapp::wa_disconnect,
            whatsapp::wa_select_chat,
            whatsapp::wa_send,
            wol::wol_status,
            wol::wol_fix,
            outside::outside_status,
            outside::outside_install_tailscale,
            outside::outside_open_tailscale,
            outside::outside_fix_firewall,
            outside::wake_outside_status,
            outside::wake_outside_set,
        ])
        .setup(|app| {
            log::write("info", &format!("Nook {} açıldı", app.package_info().version));
            let monitors: Vec<String> = app
                .available_monitors()
                .unwrap_or_default()
                .iter()
                .map(|m| format!("\"{}\" {}x{} @{},{} ölçek %{:.0}", window::monitor_name(m), m.size().width, m.size().height, m.position().x, m.position().y, m.scale_factor() * 100.0))
                .collect();
            log::write("info", &format!("ekranlar ({}): {}", monitors.len(), monitors.join(" · ")));
            log::watch_main_thread(app.handle().clone());
            shortcut::spawn_retry(app.handle().clone());
            commands::spawn_wallpaper_cycle(app.handle().clone(), app.state::<Arc<Shared>>().inner().clone());
            let island = app
                .get_webview_window(window::ISLAND)
                .expect("island penceresi tauri.conf.json'da tanımlı olmalı");

            if let Some(monitor) = window::primary_monitor(app.handle()) {
                window::place_on(&island, &monitor)?;
            }
            // Başlangıçta tamamen tıklama-geçirgen; tracker imleç adaya girince kapatır.
            island.set_ignore_cursor_events(true)?;
            window::clear_background(&island);
            window::apply_zoom(&island);

            let shared = app.state::<Arc<Shared>>().inner().clone();
            shared.register(&island);

            window::build_tray(app.handle())?;
            wake::init(app.handle());
            stt::init();
            let handle = app.handle().clone();
            tracker::spawn(handle.clone(), shared.clone());
            clipboard::spawn(handle.clone());
            media::spawn(handle.clone());
            system::spawn(handle.clone(), shared.clone());
            fullscreen::spawn(handle.clone(), shared.clone());
            hum::spawn(handle.clone(), shared.clone());
            buddy::spawn(handle.clone(), shared);
            privacy::spawn(handle.clone());
            downloads::spawn(handle.clone());
            audio::spawn(handle.clone());
            lukonnect::spawn(handle.clone());
            claude::spawn(handle.clone());
            notify::spawn(handle.clone());
            net::spawn(handle.clone());
            share::spawn(handle.clone());
            shield::recover();
            remote::spawn(handle.clone());
            whatsapp::spawn(handle.clone());
            powertimer::spawn(handle.clone());
            outside::spawn();
            brightness::spawn(handle);

            island.show()?;
            Ok(())
        })
        .on_window_event(|win, event| {
            shield::on_window_event(win, event);
            whatsapp::on_window_event(win, event);
            studio::on_window_event(win, event);
            let shared = win.state::<Arc<Shared>>();
            match event {
                // Tracker, imleci pencere-yerel koordinata çevirmek için konum/ölçeği önbellekte tutar.
                WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. } => {
                    if let (Ok(pos), Ok(scale)) = (win.outer_position(), win.scale_factor()) {
                        shared.set_geometry(win.label(), pos, scale);
                    }
                    // Ana ada taşınınca yanındaki ses kartı da gelsin
                    if win.label() == window::ISLAND {
                        if let Some(w) = win.app_handle().get_webview_window(window::ISLAND) {
                            argus::follow_sound(&w);
                        }
                    }
                }
                WindowEvent::Destroyed => shared.unregister(win.label()),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("Nook başlatılamadı")
        // Günlükte "kapandı" yoksa Nook çökmüş ya da zorla kapatılmış demektir
        .run(|_, event| {
            if let RunEvent::Exit = event {
                shield::restore_on_exit();
                log::write("info", "Nook kapandı");
            }
        });
}

/// Windows Ayarlar › Saat ve dil › Bölge'deki ülke kodu ("TR"); okunamazsa boş
fn system_region() -> String {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        winreg::RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Control Panel\International\Geo")
            .and_then(|k| k.get_value::<String, _>("Name"))
            .unwrap_or_default()
    }
    #[cfg(not(windows))]
    String::new()
}
