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

use dirs_next::data_dir;
use std::path::PathBuf;
use tauri::Manager;

pub mod mime;

#[cfg(windows)]
const AIOHUB_DATA_DIR_REGISTRY_KEY: &str = r"Software\com.mty.aiohub";
#[cfg(windows)]
const AIOHUB_DATA_DIR_REGISTRY_VALUE: &str = "DataDir";

#[cfg(windows)]
fn installer_selected_data_dir() -> Result<Option<PathBuf>, String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    let value = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(AIOHUB_DATA_DIR_REGISTRY_KEY)
        .and_then(|key| key.get_value::<String, _>(AIOHUB_DATA_DIR_REGISTRY_VALUE));
    match value {
        Ok(value) => {
            let path = PathBuf::from(value);
            if !path.is_absolute() {
                return Err(format!("安装时设置的数据目录无效：{}", path.display()));
            }
            Ok(Some(path))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("无法读取安装时设置的数据目录：{error}")),
    }
}

// Keep the root stable for the lifetime of the data lock, including across installer updates.
pub(crate) fn startup_data_dir(config: &tauri::Config) -> Result<&'static PathBuf, String> {
    static ROOT: std::sync::OnceLock<Result<PathBuf, String>> = std::sync::OnceLock::new();
    ROOT.get_or_init(|| prepare_data_dir(resolve_app_data_dir(config)?))
        .as_ref()
        .map_err(Clone::clone)
}

pub fn get_app_data_dir(config: &tauri::Config) -> PathBuf {
    startup_data_dir(config)
        .expect("data directory validated at startup")
        .clone()
}

pub(crate) fn resolve_app_data_dir(config: &tauri::Config) -> Result<PathBuf, String> {
    if let Some(value) = std::env::var_os("AIO_PORTABLE_DATA_DIR") {
        if value.is_empty() {
            return Err("请指定有效的数据目录".into());
        }
        return std::path::absolute(value).map_err(|e| format!("无法解析指定的数据目录：{e}"));
    }
    if std::env::var("AIO_PORTABLE_MODE").as_deref() == Ok("1") {
        let exe = std::env::current_exe().map_err(|e| format!("无法定位便携版：{e}"))?;
        return exe
            .parent()
            .map(|dir| dir.join("data"))
            .ok_or_else(|| "无法定位便携版目录".into());
    }
    #[cfg(windows)]
    if let Some(path) = installer_selected_data_dir()? {
        return Ok(path);
    }
    data_dir()
        .map(|p| p.join(&config.identifier))
        .ok_or_else(|| "无法获取系统数据目录".into())
}

#[cfg(windows)]
pub(crate) fn save_installer_data_dir(path: &std::path::Path) -> Result<(), String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(AIOHUB_DATA_DIR_REGISTRY_KEY)
        .and_then(|(key, _)| key.set_value(AIOHUB_DATA_DIR_REGISTRY_VALUE, &path.as_os_str()))
        .map_err(|e| format!("已复制到 {}，但保存数据目录设置失败：{e}", path.display()))
}

fn prepare_data_dir(path: PathBuf) -> Result<PathBuf, String> {
    let failed = |e| {
        format!(
            "无法打开数据目录 {}，请检查磁盘和访问权限。\n{e}",
            path.display()
        )
    };
    std::fs::create_dir_all(&path).map_err(failed)?;
    // Unix FS scope checks need the same physical root as the frontend.
    #[cfg(unix)]
    let path = std::fs::canonicalize(&path).map_err(failed)?;
    Ok(path)
}

// 打印当前窗口列表
pub(crate) fn print_window_list(app_handle: &tauri::AppHandle) {
    let windows = app_handle.webview_windows();
    let window_labels: Vec<String> = windows.keys().map(|k| k.to_string()).collect();

    log::info!("========================================");
    log::info!("当前窗口列表 (总数: {})", window_labels.len());
    log::info!("========================================");
    for (index, label) in window_labels.iter().enumerate() {
        log::info!("  [{}] {}", index + 1, label);
    }
    log::info!("========================================");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_selected_root_reports_the_actual_path() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("occupied");
        std::fs::write(&file, b"original").unwrap();
        let selected = file.join("data");
        let error = prepare_data_dir(selected.clone()).unwrap_err();
        assert!(error.contains(&selected.display().to_string()));
        assert_eq!(std::fs::read(file).unwrap(), b"original");
    }
}
