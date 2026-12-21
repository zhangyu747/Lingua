use std::sync::Mutex;
use windows_sys::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{GetForegroundWindow, IsWindow, SetForegroundWindow},
    System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
    UI::Shell::{SHBrowseForFolderW, SHGetPathFromIDListW, BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS, BFFM_INITIALIZED, BROWSEINFOW},
};

// All settings pages share one native picker, even if React remounts the page.
static ACTIVE_PICKER: Mutex<()> = Mutex::new(());

unsafe extern "system" fn on_open(dialog: HWND, message: u32, _: isize, owner: isize) -> i32 {
    if message == BFFM_INITIALIZED && GetForegroundWindow() == owner as HWND {
        SetForegroundWindow(dialog);
    }
    0
}

#[tauri::command]
pub async fn choose_game_directory(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    pick(window, "选择 Deadlock 安装目录（包含 game 文件夹）\0").await
}

pub async fn pick(window: tauri::WebviewWindow, prompt: &'static str) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _active = ACTIVE_PICKER.try_lock().map_err(|_| "已有目录选择窗口，请先选择或取消")?;
        let owner = window.hwnd().map_err(|_| "无法获取灵语窗口")?.0;
        if owner.is_null() || unsafe { IsWindow(owner) } == 0 {
            return Err("灵语窗口已关闭".into());
        }
        let title: Vec<u16> = prompt.encode_utf16().collect();
        let mut buffer = [0u16; 260];
        let info = BROWSEINFOW {
            hwndOwner: owner,
            lpfn: Some(on_open),
            lParam: owner as isize,
            lpszTitle: title.as_ptr(),
            ulFlags: BIF_NEWDIALOGSTYLE | BIF_RETURNONLYFSDIRS,
            ..Default::default()
        };
        // The folder picker allocates an ITEMIDLIST on this STA thread.
        unsafe {
            if CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) < 0 {
                return Err("无法打开系统目录选择器".to_owned());
            }
            let item = SHBrowseForFolderW(&info);
            let result = if item.is_null() {
                Ok(None)
            } else {
                let success = SHGetPathFromIDListW(item, buffer.as_mut_ptr());
                CoTaskMemFree(item.cast());
                if success == 0 { Err("选择的目录无法读取".to_owned()) }
                else {
                    let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
                    Ok(Some(String::from_utf16_lossy(&buffer[..end])))
                }
            };
            CoUninitialize();
            result
        }
    }).await.map_err(|_| "目录选择器异常".to_owned())?
}
