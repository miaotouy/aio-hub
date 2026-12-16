//! Application-owned VCP admin page, isolated from the application IPC bridge.
use super::web_panel::{self, WebPanel};
use tauri::AppHandle;

const LABEL: &str = "vcp-admin-panel";

pub(crate) fn is_page(label: &str) -> bool {
    label == LABEL
}

#[tauri::command]
pub async fn open_vcp_admin_panel_window(app: AppHandle, url: String) -> Result<(), String> {
    let target = url::Url::parse(&url).map_err(|_| "管理面板地址无效")?;
    if !web_panel::allowed(&target) {
        return Err("管理面板仅支持 HTTP 或 HTTPS 地址".into());
    }
    WebPanel::Navigate {
        profile: "vcp-admin",
    }
    .open(app, LABEL.into(), "VCP 管理面板 · AIO Hub".into(), target)
    .await
}
