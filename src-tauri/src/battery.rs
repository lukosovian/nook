//! Pil bakımı: pilin tasarım kapasitesi ve şu anki tam dolu kapasitesi (aşınma için).
//! Windows'un pil sürücüsüne doğrudan sorulur (SetupDi + IOCTL_BATTERY_QUERY_INFORMATION); pil yoksa `None`.

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryHealth {
    /// mWh
    pub design: u32,
    /// mWh
    pub full: u32,
    pub cycles: u32,
}

#[tauri::command]
pub async fn battery_health() -> Option<BatteryHealth> {
    tauri::async_runtime::spawn_blocking(imp::health).await.ok().flatten()
}

#[cfg(windows)]
mod imp {
    use super::BatteryHealth;
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInterfaces, SetupDiGetClassDevsW, SetupDiGetDeviceInterfaceDetailW, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT,
        SP_DEVICE_INTERFACE_DATA, SP_DEVICE_INTERFACE_DETAIL_DATA_W,
    };
    use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows_sys::Win32::System::Power::{BatteryInformation, BATTERY_INFORMATION, BATTERY_QUERY_INFORMATION, GUID_DEVICE_BATTERY, IOCTL_BATTERY_QUERY_INFORMATION, IOCTL_BATTERY_QUERY_TAG};
    use windows_sys::Win32::System::IO::DeviceIoControl;

    /// İlk pil (çoğu laptopta tek pil vardır; iki pilliyse toplanır)
    pub fn health() -> Option<BatteryHealth> {
        let mut total = BatteryHealth { design: 0, full: 0, cycles: 0 };
        unsafe {
            let set = SetupDiGetClassDevsW(&GUID_DEVICE_BATTERY, std::ptr::null(), std::ptr::null_mut(), DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
            if set == -1 || set == 0 {
                return None;
            }
            for i in 0..4 {
                let mut did: SP_DEVICE_INTERFACE_DATA = std::mem::zeroed();
                did.cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DATA>() as u32;
                if SetupDiEnumDeviceInterfaces(set, std::ptr::null(), &GUID_DEVICE_BATTERY, i, &mut did) == 0 {
                    break;
                }
                let mut need = 0u32;
                SetupDiGetDeviceInterfaceDetailW(set, &did, std::ptr::null_mut(), 0, &mut need, std::ptr::null_mut());
                if need == 0 {
                    continue;
                }
                // u64 hizalı tampon; başındaki cbSize yapının kendi boyutu olmalı
                let mut buf = vec![0u64; (need as usize).div_ceil(8) + 1];
                let detail = buf.as_mut_ptr() as *mut SP_DEVICE_INTERFACE_DETAIL_DATA_W;
                (*detail).cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32;
                if SetupDiGetDeviceInterfaceDetailW(set, &did, detail, need, std::ptr::null_mut(), std::ptr::null_mut()) == 0 {
                    continue;
                }
                let path = std::ptr::addr_of!((*detail).DevicePath) as *const u16;
                // Bilinmeyen kapasite (0xFFFFFFFF) ya da yalnızca oran bildiren piller (BATTERY_CAPACITY_RELATIVE) atlanır
                if let Some(info) = query(path).filter(|b| b.DesignedCapacity != u32::MAX && b.FullChargedCapacity != u32::MAX && b.Capabilities & 0x4000_0000 == 0) {
                    total.design += info.DesignedCapacity;
                    total.full += info.FullChargedCapacity;
                    total.cycles = total.cycles.max(info.CycleCount);
                }
            }
            SetupDiDestroyDeviceInfoList(set);
        }
        (total.design > 0 && total.full > 0).then_some(total)
    }

    unsafe fn query(path: *const u16) -> Option<BATTERY_INFORMATION> {
        let h = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null(), OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, std::ptr::null_mut());
        if h == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut out = None;
        let (mut tag, wait, mut got) = (0u32, 0u32, 0u32);
        if DeviceIoControl(h, IOCTL_BATTERY_QUERY_TAG, &wait as *const u32 as *const _, 4, &mut tag as *mut u32 as *mut _, 4, &mut got, std::ptr::null_mut()) != 0 && tag != 0 {
            let q = BATTERY_QUERY_INFORMATION { BatteryTag: tag, InformationLevel: BatteryInformation, AtRate: 0 };
            let mut info: BATTERY_INFORMATION = std::mem::zeroed();
            if DeviceIoControl(
                h,
                IOCTL_BATTERY_QUERY_INFORMATION,
                &q as *const _ as *const _,
                std::mem::size_of::<BATTERY_QUERY_INFORMATION>() as u32,
                &mut info as *mut _ as *mut _,
                std::mem::size_of::<BATTERY_INFORMATION>() as u32,
                &mut got,
                std::ptr::null_mut(),
            ) != 0
            {
                out = Some(info);
            }
        }
        CloseHandle(h);
        out
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn health() -> Option<super::BatteryHealth> {
        None
    }
}
