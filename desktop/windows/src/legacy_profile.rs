use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::sync::OnceLock;
use windows::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
        System::Threading::CreateMutexW,
        UI::WindowsAndMessaging::{MB_ICONINFORMATION, MB_OK, MessageBoxW},
    },
    core::w,
};

/// Version 0.2.37 checks this kernel object before opening the shared profile.
/// NSH has already forwarded a second NSH launch before calling this function.
pub fn acquire() -> bool {
    static HANDLE: OnceLock<OwnedHandle> = OnceLock::new();
    // SAFETY: creates a named kernel object with default security, without ownership.
    let acquired =
        unsafe { CreateMutexW(None, false, w!("Global\\BingWallpaperLib_SingleInstance")) };
    let available = acquired.ok().and_then(|handle| {
        // SAFETY: read the creation status before another Win32 call. The handle
        // belongs to this process even when the object already existed.
        let existing = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        let owned = unsafe { OwnedHandle::from_raw_handle(handle.0) };
        (!existing).then_some(owned)
    });
    if let Some(handle) = available {
        return HANDLE.set(handle).is_ok();
    }
    if !std::env::args().any(|arg| arg == "--background") {
        // SAFETY: both strings are static and this synchronous dialog has no owner.
        unsafe {
            MessageBoxW(
                None,
                w!(
                    "请先退出正在运行的壁纸库（包括系统托盘），再打开新版。\nClose the running wallpaper library, including its tray icon, then try again."
                ),
                w!("Bing Wallpaper Library"),
                MB_OK | MB_ICONINFORMATION,
            )
        };
    }
    false
}
