// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

use tokio::io::{AsyncBufReadExt, BufReader};

pub(super) fn log_worker_exit(generation: u64, status: std::process::ExitStatus) {
    // Windows crash codes are easier to identify in hexadecimal (e.g. 0xc0000005).
    let code_hex = status.code().map(|code| format!("0x{:08x}", code as u32));
    if status.success() {
        log::info!("[BACKGROUND_JS_RUNTIME] Worker 已退出: generation={generation}, status={status}, codeHex={code_hex:?}");
    } else {
        log::error!("[BACKGROUND_JS_RUNTIME] Worker 异常退出: generation={generation}, status={status}, codeHex={code_hex:?}");
    }
}

pub(super) async fn log_worker_stderr(stderr: tokio::process::ChildStderr, generation: u64) {
    let mut reader = BufReader::new(stderr);
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line).await {
            Ok(0) => break,
            Ok(_) => {
                // Native crashes may leave a final line without a newline or non-UTF-8 bytes.
                let message = String::from_utf8_lossy(&line);
                log::warn!(
                    "[BACKGROUND_JS_RUNTIME] Worker stderr: generation={generation}, {}",
                    message.trim_end()
                );
            }
            Err(error) => {
                log::error!("[BACKGROUND_JS_RUNTIME] 读取 Worker stderr 失败: generation={generation}, error={error}");
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{log_worker_exit, log_worker_stderr};

    struct DiagnosticLogger(std::sync::Mutex<Vec<String>>);
    static DIAGNOSTIC_LOGGER: DiagnosticLogger =
        DiagnosticLogger(std::sync::Mutex::new(Vec::new()));

    impl log::Log for DiagnosticLogger {
        fn enabled(&self, _: &log::Metadata<'_>) -> bool {
            true
        }
        fn log(&self, record: &log::Record<'_>) {
            if record.target() == module_path!().trim_end_matches("::tests") {
                self.0.lock().unwrap().push(record.args().to_string());
            }
        }
        fn flush(&self) {}
    }

    // A crashed worker must leave its final stderr fragment and exit code in host diagnostics.
    #[tokio::test]
    async fn retains_stderr_and_exit_status_after_worker_failure() {
        log::set_logger(&DIAGNOSTIC_LOGGER).unwrap();
        log::set_max_level(log::LevelFilter::Trace);
        let mut command = if cfg!(windows) {
            let mut command = tokio::process::Command::new("cmd.exe");
            command.args(["/D", "/C", "echo worker-failure-line 1>&2 & <nul set /p =worker-final-fragment 1>&2 & exit /b 7"]);
            command
        } else {
            let mut command = tokio::process::Command::new("sh");
            command.args([
                "-c",
                "printf 'worker-failure-line\\nworker-final-fragment' >&2; exit 7",
            ]);
            command
        };
        let mut child = command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let stderr = tokio::spawn(log_worker_stderr(child.stderr.take().unwrap(), 42));
        let status = child.wait().await.unwrap();
        stderr.await.unwrap();
        log_worker_exit(42, status);
        let records = DIAGNOSTIC_LOGGER.0.lock().unwrap();
        assert!(records
            .iter()
            .any(|line| line.contains("worker-failure-line")));
        assert!(records
            .iter()
            .any(|line| line.contains("worker-final-fragment")));
        assert!(records.iter().any(|line| line.contains("0x00000007")));
    }
}
