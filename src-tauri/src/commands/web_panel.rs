//! External HTTP pages, constructed on the UI thread without application IPC.
use std::path::PathBuf;
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use url::Url;

pub(super) fn allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
}

pub(super) fn activate(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_minimized()? {
        window.unminimize()?;
    }
    window.show()?;
    window.set_focus()
}

pub(super) enum WebPanel {
    Navigate { profile: &'static str },
    Editor,
}

impl WebPanel {
    pub(super) async fn open(
        self,
        app: AppHandle,
        label: String,
        title: String,
        target: Url,
    ) -> Result<(), String> {
        // Editors with the same origin can have different accounts and local drafts.
        let profile = match self {
            Self::Navigate { profile } => profile,
            Self::Editor => &label,
        };
        let directory = crate::get_app_data_dir(app.config())
            .join("web-panels")
            .join(profile);
        tokio::fs::create_dir_all(&directory)
            .await
            .map_err(|e| e.to_string())?;
        let handle = app.clone();
        let (send, receive) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = send.send(self.open_on_main_thread(&handle, label, title, target, directory));
        })
        .map_err(|e| e.to_string())?;
        receive
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }

    fn open_on_main_thread(
        self,
        app: &AppHandle,
        label: String,
        title: String,
        target: Url,
        directory: PathBuf,
    ) -> tauri::Result<()> {
        if let Some(window) = app.get_webview_window(&label) {
            match self {
                Self::Navigate { .. } => window.navigate(target)?,
                Self::Editor => window.set_title(&title)?,
            }
            return activate(&window);
        }
        let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(target))
            .title(title)
            .inner_size(1200.0, 850.0)
            .min_inner_size(640.0, 480.0)
            .disable_drag_drop_handler();
        #[cfg(windows)]
        let builder = builder.data_directory(directory);
        #[cfg(not(windows))]
        let builder = match self {
            Self::Editor => builder.data_directory(directory),
            Self::Navigate { .. } => builder,
        };
        let builder = match self {
            Self::Navigate { .. } => builder
                .on_navigation(allowed)
                .on_new_window(|_, _| NewWindowResponse::Deny),
            Self::Editor => {
                let app = app.clone();
                builder
                    .on_navigation(super::comfy_editor::allow_navigation)
                    .on_page_load(super::comfy_editor::on_page_load)
                    .on_new_window(move |url, _| {
                        super::comfy_editor::on_publish_signal(&app, &label, &url);
                        NewWindowResponse::Deny
                    })
            }
        };
        wry::with_unprivileged_webview(|| builder.build())?;
        Ok(())
    }
}
