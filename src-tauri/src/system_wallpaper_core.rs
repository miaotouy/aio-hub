// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperInfo {
    pub monitor_index: u32,
    pub monitor_name: String,
    pub path: String,
}

pub fn get_system_wallpapers() -> Result<Vec<WallpaperInfo>, String> {
    #[cfg(windows)]
    {
        get_windows_wallpapers()
    }
    #[cfg(target_os = "macos")]
    {
        get_macos_wallpapers()
    }
    #[cfg(target_os = "linux")]
    {
        get_linux_wallpapers()
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Err("当前系统暂不支持获取壁纸".to_string())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn wallpaper_infos_from_paths(paths: Vec<String>) -> Vec<WallpaperInfo> {
    paths
        .into_iter()
        .filter(|path| !path.is_empty())
        .enumerate()
        .map(|(index, path)| WallpaperInfo {
            monitor_index: index as u32,
            monitor_name: format!("屏幕 {}", index + 1),
            path,
        })
        .collect()
}

#[cfg(windows)]
fn get_windows_wallpapers() -> Result<Vec<WallpaperInfo>, String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{DesktopWallpaper, IDesktopWallpaper};

    struct ComApartmentGuard {
        should_uninitialize: bool,
    }

    impl Drop for ComApartmentGuard {
        fn drop(&mut self) {
            if self.should_uninitialize {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct CoTaskMemWideString(PWSTR);

    impl Drop for CoTaskMemWideString {
        fn drop(&mut self) {
            unsafe { CoTaskMemFree(Some(self.0.as_ptr().cast())) };
        }
    }

    let initialize_result = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let should_uninitialize = if initialize_result.is_ok() {
        true
    } else if initialize_result == RPC_E_CHANGED_MODE {
        false
    } else {
        return Err(format!("初始化 COM 库失败: {}", initialize_result));
    };
    let _com_guard = ComApartmentGuard {
        should_uninitialize,
    };

    let desktop_wallpaper: IDesktopWallpaper = unsafe {
        CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL)
            .map_err(|error| format!("无法创建 IDesktopWallpaper 实例: {}", error))?
    };
    let monitor_count = unsafe {
        desktop_wallpaper
            .GetMonitorDevicePathCount()
            .map_err(|error| format!("无法获取显示器数量: {}", error))?
    };

    let mut wallpapers = Vec::with_capacity(monitor_count as usize);
    for index in 0..monitor_count {
        let monitor_id = CoTaskMemWideString(unsafe {
            desktop_wallpaper
                .GetMonitorDevicePathAt(index)
                .map_err(|error| format!("无法获取屏幕 {} 的设备路径: {}", index + 1, error))?
        });
        let wallpaper_path = CoTaskMemWideString(unsafe {
            desktop_wallpaper
                .GetWallpaper(monitor_id.0)
                .map_err(|error| format!("无法获取屏幕 {} 的壁纸: {}", index + 1, error))?
        });
        let path = unsafe { wallpaper_path.0.to_string() }
            .map_err(|error| format!("屏幕 {} 的壁纸路径不是有效 Unicode: {}", index + 1, error))?;
        if !path.is_empty() {
            wallpapers.push(WallpaperInfo {
                monitor_index: index,
                monitor_name: format!("屏幕 {}", index + 1),
                path,
            });
        }
    }

    if wallpapers.is_empty() {
        return Err("系统未返回任何有效的壁纸路径".to_string());
    }

    Ok(wallpapers)
}

#[cfg(target_os = "macos")]
fn get_macos_wallpapers() -> Result<Vec<WallpaperInfo>, String> {
    use std::process::Command;

    const SCRIPT: &str = r#"
const systemEvents = Application("System Events");
const paths = systemEvents.desktops().map((desktop) => String(desktop.picture()));
JSON.stringify(paths);
"#;

    let output = Command::new("osascript")
        .args(["-l", "JavaScript", "-e", SCRIPT])
        .output()
        .map_err(|error| format!("执行 JavaScript for Automation 失败: {}", error))?;

    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("获取 macOS 壁纸失败: {}", message));
    }

    let paths: Vec<String> = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("解析 macOS 壁纸结果失败: {}", error))?;
    let wallpapers = wallpaper_infos_from_paths(paths);
    if wallpapers.is_empty() {
        return Err("系统未返回任何有效的壁纸路径".to_string());
    }

    Ok(wallpapers)
}

#[cfg(any(target_os = "linux", test))]
fn strip_wrapping_quotes(value: &str) -> &str {
    let value = value.trim();
    if value.len() >= 2 {
        let bytes = value.as_bytes();
        if (bytes[0] == b'\'' && bytes[value.len() - 1] == b'\'')
            || (bytes[0] == b'"' && bytes[value.len() - 1] == b'"')
        {
            return &value[1..value.len() - 1];
        }
    }
    value
}

#[cfg(any(target_os = "linux", test))]
fn kde_wallpaper_values(config: &str) -> Vec<&str> {
    config
        .lines()
        .filter_map(|line| line.trim().strip_prefix("Image="))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .collect()
}

#[cfg(target_os = "linux")]
fn normalize_linux_wallpaper_path(value: &str) -> Option<String> {
    use std::path::Path;

    let value = strip_wrapping_quotes(value);
    if value.starts_with("file:") {
        return url::Url::parse(value)
            .ok()?
            .to_file_path()
            .ok()
            .map(|path| path.to_string_lossy().to_string());
    }

    Path::new(value).is_absolute().then(|| value.to_string())
}

#[cfg(target_os = "linux")]
fn read_gsettings_value(schema: &str, key: &str) -> Result<String, String> {
    use std::process::Command;

    let output = Command::new("gsettings")
        .args(["get", schema, key])
        .output()
        .map_err(|error| format!("无法执行 gsettings: {}", error))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(format!("读取 {} 失败: {}", key, message));
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[cfg(target_os = "linux")]
fn get_gnome_wallpapers() -> Result<Vec<WallpaperInfo>, String> {
    const BACKGROUND_SCHEMA: &str = "org.gnome.desktop.background";
    let prefers_dark = read_gsettings_value("org.gnome.desktop.interface", "color-scheme")
        .map(|value| value.contains("prefer-dark"))
        .unwrap_or(false);
    let keys = if prefers_dark {
        ["picture-uri-dark", "picture-uri"]
    } else {
        ["picture-uri", "picture-uri-dark"]
    };

    let mut errors = Vec::new();
    for key in keys {
        match read_gsettings_value(BACKGROUND_SCHEMA, key) {
            Ok(value) => {
                if let Some(path) = normalize_linux_wallpaper_path(&value) {
                    return Ok(wallpaper_infos_from_paths(vec![path]));
                }
                errors.push(format!("{} 未返回本地文件路径", key));
            }
            Err(error) => errors.push(error),
        }
    }

    Err(errors.join("；"))
}

#[cfg(target_os = "linux")]
fn get_kde_wallpapers() -> Result<Vec<WallpaperInfo>, String> {
    use std::collections::HashSet;
    use std::path::PathBuf;

    let config_dir = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
        .ok_or_else(|| "无法确定 KDE 配置目录".to_string())?;
    let config_path = config_dir.join("plasma-org.kde.plasma.desktop-appletsrc");
    let config = std::fs::read_to_string(&config_path).map_err(|error| {
        format!(
            "读取 KDE 壁纸配置失败（{}）: {}",
            config_path.display(),
            error
        )
    })?;

    let mut seen = HashSet::new();
    let paths = kde_wallpaper_values(&config)
        .into_iter()
        .filter_map(normalize_linux_wallpaper_path)
        .filter(|path| seen.insert(path.clone()))
        .collect::<Vec<_>>();

    if paths.is_empty() {
        return Err("KDE 配置中没有找到当前壁纸路径".to_string());
    }

    Ok(wallpaper_infos_from_paths(paths))
}

#[cfg(target_os = "linux")]
fn get_linux_wallpapers() -> Result<Vec<WallpaperInfo>, String> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .or_else(|_| std::env::var("DESKTOP_SESSION"))
        .unwrap_or_default()
        .to_ascii_lowercase();
    let prefer_kde = desktop.contains("kde") || desktop.contains("plasma");

    let detectors: [fn() -> Result<Vec<WallpaperInfo>, String>; 2] = if prefer_kde {
        [get_kde_wallpapers, get_gnome_wallpapers]
    } else {
        [get_gnome_wallpapers, get_kde_wallpapers]
    };

    let mut errors = Vec::new();
    for detect in detectors {
        match detect() {
            Ok(wallpapers) => return Ok(wallpapers),
            Err(error) => errors.push(error),
        }
    }

    Err(format!(
        "当前 Linux 桌面环境暂未探测到壁纸：{}",
        errors.join("；")
    ))
}

#[cfg(test)]
mod wallpaper_tests {
    use super::{kde_wallpaper_values, strip_wrapping_quotes, wallpaper_infos_from_paths};

    #[test]
    fn strips_only_matching_wrapping_quotes() {
        assert_eq!(
            strip_wrapping_quotes(" 'file:///tmp/a,b.jpg' "),
            "file:///tmp/a,b.jpg"
        );
        assert_eq!(
            strip_wrapping_quotes("\"/tmp/wallpaper.png\""),
            "/tmp/wallpaper.png"
        );
        assert_eq!(
            strip_wrapping_quotes("'/tmp/wallpaper.png\""),
            "'/tmp/wallpaper.png\""
        );
    }

    #[test]
    fn extracts_only_kde_image_entries() {
        let config = "[Wallpaper]\nImage=file:///tmp/first.jpg\nPreviewImage=file:///tmp/preview.jpg\nImage=/tmp/second.png\n";
        assert_eq!(
            kde_wallpaper_values(config),
            vec!["file:///tmp/first.jpg", "/tmp/second.png"]
        );
    }

    #[test]
    fn creates_stable_monitor_metadata_and_skips_empty_paths() {
        let wallpapers = wallpaper_infos_from_paths(vec![
            "C:\\first.jpg".to_string(),
            String::new(),
            "C:\\second.jpg".to_string(),
        ]);
        assert_eq!(wallpapers.len(), 2);
        assert_eq!(wallpapers[0].monitor_index, 0);
        assert_eq!(wallpapers[0].monitor_name, "屏幕 1");
        assert_eq!(wallpapers[1].monitor_index, 1);
        assert_eq!(wallpapers[1].monitor_name, "屏幕 2");
    }
}
