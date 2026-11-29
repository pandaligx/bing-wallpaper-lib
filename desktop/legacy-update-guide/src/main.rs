#![cfg_attr(not(test), windows_subsystem = "windows")]

use std::{process::ExitCode, ptr};
use windows_sys::{
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        Globalization::GetUserDefaultUILanguage,
        Graphics::Gdi::{
            BI_RGB, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HALFTONE, SRCCOPY, SetBrushOrgEx,
            SetStretchBltMode, StretchDIBits,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Controls::DRAWITEMSTRUCT,
            Input::KeyboardAndMouse::SetFocus,
            Shell::ShellExecuteW,
            WindowsAndMessaging::{
                DialogBoxParamW, EndDialog, GetDlgItem, IDCANCEL, MB_ICONINFORMATION, MB_OK,
                MessageBoxW, SW_SHOWNORMAL, WM_CLOSE, WM_COMMAND, WM_DRAWITEM, WM_INITDIALOG,
            },
        },
    },
    core::w,
};

fn paint_gallery(item: &DRAWITEMSTRUCT) {
    let (width, height): (i32, i32) = include!(concat!(env!("OUT_DIR"), "/gallery_size.rs"));
    let pixels = include_bytes!(concat!(env!("OUT_DIR"), "/gallery.bgra"));
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..Default::default()
        },
        ..Default::default()
    };
    let rect = item.rcItem;
    // SAFETY: The dialog owns this DC while handling WM_DRAWITEM. The build script
    // generated width * height complete BGRA pixels in top-down order.
    unsafe {
        SetStretchBltMode(item.hDC, HALFTONE);
        SetBrushOrgEx(item.hDC, 0, 0, ptr::null_mut());
        StretchDIBits(
            item.hDC,
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            0,
            0,
            width,
            height,
            pixels.as_ptr().cast(),
            &info,
            DIB_RGB_COLORS,
            SRCCOPY,
        );
    }
}

unsafe extern "system" fn dialog(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> isize {
    if msg == WM_INITDIALOG {
        // SAFETY: Both dialog templates contain an IDCANCEL button.
        unsafe { SetFocus(GetDlgItem(hwnd, IDCANCEL)) };
        return 0;
    }
    if msg == WM_DRAWITEM && wparam == 110 && lparam != 0 {
        // SAFETY: WM_DRAWITEM supplies a DRAWITEMSTRUCT for this synchronous draw.
        paint_gallery(unsafe { &*(lparam as *const DRAWITEMSTRUCT) });
        return 1;
    }
    let command = (wparam & 0xffff) as i32;
    if msg == WM_CLOSE || (msg == WM_COMMAND && command == IDCANCEL) {
        // SAFETY: Windows supplied this live modal dialog handle.
        unsafe { EndDialog(hwnd, 0) };
        return 1;
    }
    if msg != WM_COMMAND {
        return 0;
    }
    let url = match command {
        301 => w!("https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/v0.3.0"),
        302 => w!("https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.3.0"),
        _ => return 0,
    };
    // SAFETY: Both targets are static HTTPS release pages selected by a button.
    let opened = unsafe {
        ShellExecuteW(
            hwnd,
            w!("open"),
            url,
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if opened as isize <= 32 {
        // Show the actual address if Windows has no default browser.
        unsafe {
            MessageBoxW(
                hwnd,
                url,
                w!("Bing Wallpaper Library"),
                MB_OK | MB_ICONINFORMATION,
            )
        };
    }
    1
}

fn exit_status(repair_requested: bool, dialog_opened: bool) -> ExitCode {
    // 0.2.37 deletes its executable on a successful --repair-update-paths.
    // Its failure branch restarts the original application without deleting it.
    if repair_requested || !dialog_opened {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

fn main() -> ExitCode {
    let repair_requested = std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--repair-update-paths");
    // SAFETY: The integer resource IDs name compiled-in DIALOGEX templates.
    let result = unsafe {
        let template = if GetUserDefaultUILanguage() & 0x03ff == 0x04 {
            200
        } else {
            201
        };
        DialogBoxParamW(
            GetModuleHandleW(ptr::null()),
            template as *const u16,
            ptr::null_mut(),
            Some(dialog),
            0,
        )
    };
    exit_status(repair_requested, result != -1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_legacy_handoff_retains_the_installed_executable() {
        assert_eq!(exit_status(true, true), ExitCode::FAILURE);
        assert_eq!(exit_status(true, false), ExitCode::FAILURE);
        assert_eq!(exit_status(false, true), ExitCode::SUCCESS);
        assert_eq!(exit_status(false, false), ExitCode::FAILURE);
    }
}
