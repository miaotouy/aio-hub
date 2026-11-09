//! Native policy is installed on a blank page before any untrusted navigation.
use super::Failure;
use std::time::Duration;
use tauri::WebviewWindow;
use tokio::sync::oneshot;
async fn completion(receiver: oneshot::Receiver<Result<(), Failure>>) -> Result<(), Failure> {
    tokio::time::timeout(Duration::from_secs(15), receiver)
        .await
        .map_err(|_| Failure::Cleanup)?
        .map_err(|_| Failure::Cleanup)?
}
#[cfg(windows)]
pub(super) async fn configure(window: &WebviewWindow) -> Result<(), Failure> {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler};
    let (sender, receiver) = oneshot::channel();
    window
        .with_webview(move |view| {
            let result = (|| unsafe {
                let core = view.controller().CoreWebView2()?;
                let settings = core.Settings()?;
                // Disable the native IPC transport, not just JavaScript's convenience globals.
                settings.SetIsWebMessageEnabled(false)?;
                settings.SetAreHostObjectsAllowed(false)?;
                settings.SetAreDefaultScriptDialogsEnabled(false)?;
                settings.SetAreDevToolsEnabled(false)?;
                settings.SetAreDefaultContextMenusEnabled(false)?;
                let mut token = 0;
                core.add_PermissionRequested(
                    &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                        if let Some(args) = args {
                            args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                Ok::<_, windows_core61::Error>(())
            })()
            .map_err(|_| Failure::Load);
            let _ = sender.send(result);
        })
        .map_err(|_| Failure::Load)?;
    completion(receiver).await
}
#[cfg(windows)]
pub(super) async fn begin_stop(
    window: &WebviewWindow,
) -> Result<oneshot::Receiver<Result<(), Failure>>, Failure> {
    use std::sync::Mutex;
    use webview2_com::{BrowserProcessExitedEventHandler, Microsoft::Web::WebView2::Win32::*};
    use windows_core61::Interface;
    let (ready, receiver) = oneshot::channel();
    window
        .with_webview(move |view| {
            let result = (|| unsafe {
                let environment = view.environment().cast::<ICoreWebView2Environment5>()?;
                let (completed, exited) = oneshot::channel();
                let completed = Mutex::new(Some(completed));
                // Wry drops its environment at window destruction. Retain the event source
                // until process exit, then unregister to release this reference cycle.
                let keep_environment = environment.clone();
                let event_token = std::sync::Arc::new(Mutex::new(0));
                let callback_token = event_token.clone();
                let mut token = 0;
                environment.add_BrowserProcessExited(
                    &BrowserProcessExitedEventHandler::create(Box::new(move |_, _| {
                        if let Ok(token) = callback_token.lock() {
                            let _ = keep_environment.remove_BrowserProcessExited(*token);
                        }
                        if let Some(sender) =
                            completed.lock().ok().and_then(|mut sender| sender.take())
                        {
                            let _ = sender.send(Ok(()));
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                *event_token.lock().unwrap() = token;
                // Each capture has its own ephemeral environment. Closing its last controller
                // retires the InPrivate profile; the process-exit callback is the physical barrier.
                if let Err(error) = view.controller().Close() {
                    let _ = environment.remove_BrowserProcessExited(token);
                    return Err(error);
                }
                Ok::<_, windows_core61::Error>(exited)
            })()
            .map_err(|_| Failure::Cleanup);
            let _ = ready.send(result);
        })
        .map_err(|_| Failure::Cleanup)?;
    receiver.await.map_err(|_| Failure::Cleanup)?
}
#[cfg(target_os = "linux")]
pub(super) async fn configure(window: &WebviewWindow) -> Result<(), Failure> {
    use webkit2gtk::*;
    let (sender, receiver) = oneshot::channel();
    window
        .with_webview(move |view| {
            let webview = view.inner();
            let result = webview
                .user_content_manager()
                .ok_or(Failure::Load)
                .map(|manager| {
                    manager.unregister_script_message_handler("ipc");
                    webview.connect_permission_request(|_, request| {
                        request.deny();
                        true
                    });
                    // Handled synchronously: WebKit closes the last borrowed dialog reference.
                    webview.connect_script_dialog(|_, _| true);
                });
            let _ = sender.send(result);
        })
        .map_err(|_| Failure::Load)?;
    completion(receiver).await
}
#[cfg(target_os = "linux")]
pub(super) async fn begin_stop(
    window: &WebviewWindow,
) -> Result<oneshot::Receiver<Result<(), Failure>>, Failure> {
    use webkit2gtk::*;
    let (ready, receiver) = oneshot::channel();
    window
        .with_webview(move |view| {
            let webview = view.inner();
            let manager = webview
                .context()
                .and_then(|context| context.website_data_manager());
            let (sender, complete) = oneshot::channel();
            webview.terminate_web_process();
            if let Some(manager) = manager {
                manager.clear(
                    webkit2gtk::WebsiteDataTypes::ALL,
                    webkit2gtk::glib::TimeSpan::from_seconds(0),
                    None::<&webkit2gtk::gio::Cancellable>,
                    move |result| {
                        let _ = sender.send(result.map_err(|_| Failure::Cleanup));
                    },
                );
            } else {
                let _ = sender.send(Err(Failure::Cleanup));
            }
            let _ = ready.send(complete);
        })
        .map_err(|_| Failure::Cleanup)?;
    receiver.await.map_err(|_| Failure::Cleanup)
}
#[cfg(not(any(windows, target_os = "linux")))]
pub(super) async fn configure(_: &WebviewWindow) -> Result<(), Failure> {
    Err(Failure::Unavailable)
}
#[cfg(not(any(windows, target_os = "linux")))]
pub(super) async fn begin_stop(
    _: &WebviewWindow,
) -> Result<oneshot::Receiver<Result<(), Failure>>, Failure> {
    Err(Failure::Unavailable)
}

pub(super) async fn finish_stop(
    receiver: oneshot::Receiver<Result<(), Failure>>,
) -> Result<(), Failure> {
    completion(receiver).await
}
