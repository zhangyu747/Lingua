use windows_sys::Win32::{
    System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
    UI::Shell::{SHBrowseForFolderW, SHGetPathFromIDListW, BIF_NEWDIALOGSTYLE, BIF_RETURNONLYFSDIRS, BROWSEINFOW},
};

#[tauri::command]
pub async fn choose_game_directory() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let title: Vec<u16> = "选择 Deadlock 安装目录（包含 game 文件夹）\0".encode_utf16().collect();
        let mut buffer = [0u16; 260];
        let info = BROWSEINFOW {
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
