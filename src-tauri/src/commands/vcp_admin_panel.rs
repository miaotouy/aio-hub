//! Application-owned VCP admin page, isolated from the application IPC bridge.
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "vcp-admin-panel";

pub(crate) fn is_page(label: &str) -> bool {
    label == LABEL
}

fn panel_url(value: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(value).map_err(|_| "管理面板地址无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("管理面板仅支持 HTTP 或 HTTPS 地址".into());
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_vcp_admin_panel_window(app: AppHandle, url: String) -> Result<(), String> {
    let target = panel_url(&url)?;
    let directory = crate::get_app_data_dir(app.config()).join("web-panels/vcp-admin");
    tokio::fs::create_dir_all(&directory)
        .await
        .map_err(|e| e.to_string())?;
    let handle = app.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            if let Some(window) = handle.get_webview_window(LABEL) {
                window.navigate(target).map_err(|e| e.to_string())?;
                window.unminimize().map_err(|e| e.to_string())?;
                window.show().map_err(|e| e.to_string())?;
                return window.set_focus().map_err(|e| e.to_string());
            }
            let builder = WebviewWindowBuilder::new(&handle, LABEL, WebviewUrl::External(target))
                .title("VCP 管理面板 · AIO Hub")
                .inner_size(1200.0, 850.0)
                .min_inner_size(640.0, 480.0)
                .disable_drag_drop_handler()
                .on_navigation(|url| panel_url(url.as_str()).is_ok())
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
            #[cfg(windows)]
            let builder = builder.data_directory(directory);
            #[cfg(not(windows))]
            let _ = directory;
            wry::with_unprivileged_webview(|| builder.build()).map_err(|e| e.to_string())?;
            Ok(())
        })();
        let _ = send.send(result);
    })
    .map_err(|e| e.to_string())?;
    receive.await.map_err(|e| e.to_string())?
}
