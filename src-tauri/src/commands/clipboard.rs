// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

use std::sync::{atomic, Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_clipboard_manager::ClipboardExt;

// 定义一个结构体来管理监听状态
pub struct ClipboardMonitorState {
    pub should_run: Arc<atomic::AtomicBool>,
    pub last_content: Arc<Mutex<String>>,
}

impl ClipboardMonitorState {
    pub fn new() -> Self {
        Self {
            should_run: Arc::new(atomic::AtomicBool::new(false)),
            last_content: Arc::new(Mutex::new(String::new())),
        }
    }
}

// Tauri 命令：启动剪贴板监听
#[tauri::command]
pub fn start_clipboard_monitor(app_handle: AppHandle, state: State<ClipboardMonitorState>) {
    let should_run = state.should_run.clone();
    let last_content = state.last_content.clone();
    should_run.store(true, atomic::Ordering::SeqCst);

    thread::spawn(move || {
        let mut last_clipboard_text = last_content.lock().unwrap().clone();
        while should_run.load(atomic::Ordering::SeqCst) {
            let clipboard_manager = app_handle.clipboard();
            if let Ok(current_content) = clipboard_manager.read_text() {
                if !current_content.is_empty() && current_content != last_clipboard_text {
                    last_clipboard_text = current_content.clone();
                    *last_content.lock().unwrap() = current_content.clone();
                    // 发送事件到前端
                    app_handle
                        .emit("clipboard-changed", current_content)
                        .unwrap();
                }
            }
            thread::sleep(Duration::from_millis(500)); // 每500毫秒检查一次
        }
    });
}

// Tauri 命令：停止剪贴板监听
#[tauri::command]
pub fn stop_clipboard_monitor(state: State<ClipboardMonitorState>) {
    state.should_run.store(false, atomic::Ordering::SeqCst);
}

// Tauri 命令：获取剪贴板内容类型
#[tauri::command]
pub fn get_clipboard_content_type(state: State<ClipboardMonitorState>) -> String {
    let content = state.last_content.lock().unwrap();
    if content.starts_with("{") && content.ends_with("}") {
        "json".to_string()
    } else if content.len() > 100 && content.ends_with("==") && content.contains("/") {
        "base64".to_string()
    } else {
        "text".to_string()
    }
}

#[cfg(windows)]
#[tauri::command]
pub fn copy_animated_image_file(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let path = path.replace('/', "\\");
    let file = std::path::Path::new(&path);
    if !file.is_absolute() || !file.is_file() {
        return Err("原图片文件不可用".into());
    }
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    let _clipboard = clipboard_win::Clipboard::new_attempts_for(hwnd.0, 10)
        .map_err(|error| error.to_string())?;
    clipboard_win::raw::set_file_list_with(&[path], clipboard_win::options::DoClear)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn has_qq_rich_clipboard() -> bool {
    #[cfg(windows)]
    {
        use windows::core::w;
        use windows::Win32::System::DataExchange::{
            IsClipboardFormatAvailable, RegisterClipboardFormatW,
        };

        // Both calls query a registered format without opening the clipboard.
        unsafe {
            let format = RegisterClipboardFormatW(w!("QQ_Unicode_RichEdit_Format"));
            format != 0 && IsClipboardFormatAvailable(format).is_ok()
        }
    }
    #[cfg(not(windows))]
    false
}
