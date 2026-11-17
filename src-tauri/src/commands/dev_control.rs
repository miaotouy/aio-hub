use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevControlIdentity {
    protocol_version: u32,
    instance_id: String,
    // Launcher identity remains stable when Tauri dev replaces the app process.
    startup_id: String,
    window_label: String,
    pid: u32,
}

/// Returns identity only for an explicitly opted-in debug process.
/// Release builds never read development environment variables.
#[tauri::command]
pub fn dev_control_identity(window: tauri::WebviewWindow) -> Option<DevControlIdentity> {
    #[cfg(debug_assertions)]
    {
        if std::env::var("AIO_DEV_CONTROL").as_deref() != Ok("1") {
            return None;
        }
        let instance_id = std::env::var("AIO_DEV_CONTROL_INSTANCE").ok()?;
        let startup_id = std::env::var("AIO_DEV_CONTROL_STARTUP").ok()?;
        if instance_id.is_empty() || startup_id.is_empty() {
            return None;
        }
        Some(DevControlIdentity {
            protocol_version: 1,
            instance_id,
            startup_id,
            window_label: window.label().to_string(),
            pid: std::process::id(),
        })
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = window;
        None
    }
}

/// All development WebViews sharing a profile need the same environment options.
pub fn configure_webview<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
    _config: &tauri::Config,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    #[cfg(debug_assertions)]
    let builder = if std::env::var("AIO_DEV_CONTROL").as_deref() == Ok("1") {
        builder.initialization_script(include_str!("dev_control_init.js"))
    } else {
        builder
    };

    // Ordinary dev instances also need an explicit profile: changing APPDATA /
    // LOCALAPPDATA does not redirect the Windows known folder used by WebView2.
    #[cfg(all(debug_assertions, target_os = "windows"))]
    let builder = builder.data_directory(crate::get_app_data_dir(_config).join("webview2-profile"));

    #[cfg(all(debug_assertions, target_os = "windows"))]
    {
        if std::env::var("AIO_DEV_CONTROL").as_deref() == Ok("1") {
            let mut builder = builder;
            if let Ok(directory) = std::env::var("AIO_WEBVIEW2_DATA_DIRECTORY") {
                if !directory.trim().is_empty() {
                    builder = builder.data_directory(std::path::PathBuf::from(directory));
                }
            }
            if let Ok(arguments) = std::env::var("AIO_WEBVIEW2_ADDITIONAL_BROWSER_ARGS") {
                if !arguments.trim().is_empty() {
                    return builder.additional_browser_args(&arguments);
                }
            }
            return builder;
        }
    }
    builder
}
