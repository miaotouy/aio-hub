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
    if UNPRIVILEGED.get() {
        attributes.custom_protocols.clear();
        attributes.ipc_handler = None;
    }
}
