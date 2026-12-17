// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use std::cell::Cell;
thread_local! {
    static UNPRIVILEGED: Cell<bool> = const { Cell::new(false) };
}
/// Build a WebView on this thread without application protocols or native IPC handlers.
///
/// The host must synchronously build the WebView within this scope. Native permission,
/// navigation and storage policy remain the host's responsibility. Nested scopes and
/// unwinding restore the previous construction policy.
pub fn with_unprivileged_webview<T>(build: impl FnOnce() -> T) -> T {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) {
            UNPRIVILEGED.set(self.0);
        }
    }
    let _restore = Restore(UNPRIVILEGED.replace(true));
    build()
}
pub(crate) fn restrict(attributes: &mut crate::WebViewAttributes<'_>) {
    // A synchronous host-side path check; never expose it as a browsable scheme.
    let check = attributes.custom_protocols.remove("preview-asset-check");
    if UNPRIVILEGED.get() {
        attributes.custom_protocols.clear();
        attributes.ipc_handler = None;
    } else if attributes
        .id
        .is_some_and(|id| id.starts_with("visual-preview-"))
    {
        // WebView2 injects every document-start script in child frames too. Only the
        // trusted shell may receive Tauri's invoke key, plugins and development hooks.
        for init in &mut attributes.initialization_scripts {
            init.script = format!("if (window === window.top) {{\n{}\n}}", init.script);
        }
        let asset = attributes.custom_protocols.remove("asset");
        attributes
            .custom_protocols
            .retain(|name, _| matches!(name.as_str(), "tauri" | "ipc"));
        attributes.ipc_handler = None;
        if let (Some(check), Some(asset)) = (check, asset) {
            // Only forward authorized paths to Tauri's existing range / MIME implementation.
            attributes.custom_protocols.insert(
                "asset".into(),
                Box::new(move |id, request, responder| {
                    use std::sync::{
                        atomic::{AtomicBool, Ordering},
                        Arc,
                    };
                    let allowed = Arc::new(AtomicBool::new(false));
                    let decision = allowed.clone();
                    let probe = http::Request::builder()
                        .uri(request.uri())
                        .body(Vec::new())
                        .unwrap();
                    check(
                        id,
                        probe,
                        crate::RequestAsyncResponder {
                            responder: Box::new(move |r| {
                                decision.store(r.status().is_success(), Ordering::Relaxed)
                            }),
                        },
                    );
                    if !allowed.load(Ordering::Relaxed) {
                        responder.respond(
                            http::Response::builder()
                                .status(403)
                                .body(Vec::new())
                                .unwrap(),
                        );
                        return;
                    }
                    asset(
                        id,
                        request,
                        crate::RequestAsyncResponder {
                            responder: Box::new(move |mut response| {
                                // The sandboxed srcdoc has an opaque origin (including module / font loads).
                                response.headers_mut().insert(
                                    http::header::ACCESS_CONTROL_ALLOW_ORIGIN,
                                    http::HeaderValue::from_static("null"),
                                );
                                responder.respond(response);
                            }),
                        },
                    );
                }),
            );
        }
    }
}
