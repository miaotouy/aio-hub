// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

//! Windows installer data relocation. Only the clean exit event launches a successor.
//! It runs before startup_data_dir, logging, WebView2 or the database owners open files.
use crate::{data_directory_lock::DataDirectoryLock, utils};
use std::{
    fs, io,
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::Duration,
};
use tauri::Manager;
use windows::{
    core::{w, HSTRING},
    Win32::{
        Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, WAIT_OBJECT_0},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
                COINIT_APARTMENTTHREADED,
            },
            Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        },
        UI::{
            Shell::{CLSID_ProgressDialog, IProgressDialog, PROGDLG_AUTOTIME},
            WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_OK},
        },
    },
};

const DIRECTORY: &str = "com.mty.aiohub";
const RESTART: &str = "--finish-data-migration";
const PREVIOUS_PID: &str = "AIO_MIGRATION_PARENT_PID";

#[derive(Default)]
pub(crate) struct Pending(Mutex<Option<PathBuf>>);

fn availability(config: &tauri::Config) -> Result<(), String> {
    if config.identifier != DIRECTORY
        || std::env::var_os("AIO_PORTABLE_DATA_DIR").is_some()
        || std::env::var("AIO_PORTABLE_MODE").as_deref() == Ok("1")
    {
        return Err("当前目录由便携模式或启动参数指定。请在启动配置中更改位置。".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn app_data_migration_status(app: tauri::AppHandle) -> Option<String> {
    availability(app.config()).err()
}

#[tauri::command]
pub(crate) async fn migrate_app_data(app: tauri::AppHandle, parent: PathBuf) -> Result<(), String> {
    availability(app.config())?;
    let source = crate::get_app_data_dir(app.config());
    if utils::resolve_app_data_dir(app.config())? != source {
        return Err("数据目录设置已更改，请重启后再试".into());
    }
    let parent = tauri::async_runtime::spawn_blocking(move || {
        let parent = validate_parent(&source, &parent)?;
        tempfile::tempdir_in(&parent).map_err(|e| format!("新目录无法写入：{e}"))?;
        Ok::<_, String>(parent)
    })
    .await
    .map_err(|e| e.to_string())??;
    if app
        .webview_windows()
        .keys()
        .any(|label| crate::commands::comfy_editor::is_page(label))
    {
        return Err("请先保存并关闭 ComfyUI 编辑器，再迁移应用数据".into());
    }
    let pending = app.state::<Pending>();
    let mut request = pending.0.lock().unwrap();
    if request.is_some() {
        return Err("正在准备迁移，请稍候".into());
    }
    *request = Some(parent);
    drop(request);
    app.exit(0);
    Ok(())
}

fn notify(message: &str) {
    // The previous event loop has exited and the new one hasn't started yet.
    unsafe {
        let _ = MessageBoxW(
            None,
            &HSTRING::from(message),
            w!("AIO Hub · 迁移应用数据"),
            MB_OK | MB_ICONWARNING,
        );
    }
}

pub(crate) fn start_successor(app: &tauri::AppHandle) {
    let Some(parent) = app.state::<Pending>().0.lock().unwrap().take() else {
        return;
    };
    let spawn = std::env::current_exe().and_then(|exe| {
        Command::new(exe)
            .arg(RESTART)
            .env(PREVIOUS_PID, std::process::id().to_string())
            .arg(crate::get_app_data_dir(app.config()))
            .arg(parent)
            .spawn()
    });
    if let Err(e) = spawn {
        notify(&format!(
            "无法启动迁移，原目录已保留。请重新打开应用。\n{e}"
        ));
    }
}

// Windows may still be flushing databases or releasing the single-instance mutex.
fn wait_for_exit(pid: u32) -> Result<(), String> {
    unsafe {
        let handle = match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            Ok(handle) => handle,
            Err(e) if e.code() == ERROR_INVALID_PARAMETER.to_hresult() => return Ok(()),
            Err(e) => return Err(format!("无法确认原应用已退出：{e}")),
        };
        let result = WaitForSingleObject(handle, 30_000);
        let _ = CloseHandle(handle);
        if result != WAIT_OBJECT_0 {
            return Err("原应用仍在退出，请稍后重试".into());
        }
    }
    Ok(())
}

pub(crate) fn finish_restart(config: &tauri::Config) {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(RESTART.as_ref()) {
        return;
    }
    // A later updater relaunch may replay the command line. Consume the handoff once.
    let (Ok(pid), Some(source), Some(parent)) =
        (std::env::var(PREVIOUS_PID), args.next(), args.next())
    else {
        return;
    };
    std::env::remove_var(PREVIOUS_PID);
    let Ok(pid) = pid.parse() else { return };
    let source = PathBuf::from(source);
    let run = || {
        wait_for_exit(pid)?;
        availability(config)?;
        let check_source = || {
            if utils::resolve_app_data_dir(config)? != source {
                return Err("原数据目录设置已变化，请重新选择迁移位置".to_string());
            }
            Ok(())
        };
        check_source()?;
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }
            .map_err(|e| e.to_string())?;
        let _com = scopeguard::guard((), |_| unsafe { CoUninitialize() });
        let progress = Progress::start()?;
        migrate(
            &source,
            Path::new(&parent),
            |done, total| progress.update(done, total),
            |target| {
                check_source()?;
                utils::save_installer_data_dir(target)
            },
        )
    };
    if let Err(e) = run() {
        notify(&format!("{e}\n原数据已保留，应用将按现有设置启动。"));
    }
}

fn validate_parent(source: &Path, parent: &Path) -> Result<PathBuf, String> {
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("请选择一个已有的父目录".into());
    }
    let parent = std::path::absolute(parent).map_err(|e| format!("无法解析新目录：{e}"))?;
    let physical = |p: &Path| {
        fs::canonicalize(p)
            .map(|p| PathBuf::from(p.to_string_lossy().to_lowercase()))
            .map_err(|e| format!("无法访问目录 {}：{e}", p.display()))
    };
    if physical(&parent)?.starts_with(physical(source)?) {
        return Err("请选择当前数据目录以外的位置".into());
    }
    let target = parent.join(DIRECTORY);
    match fs::symlink_metadata(&target) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(parent),
        Err(e) => Err(format!("无法检查目标目录：{e}")),
        Ok(_) => Err(format!(
            "目标位置已存在 {}，请选择其他父目录",
            target.display()
        )),
    }
}

fn migrate(
    source: &Path,
    parent: &Path,
    mut progress: impl FnMut(u64, u64) -> Result<(), String>,
    commit: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let parent = validate_parent(source, parent)?;
    let _owner = DataDirectoryLock::acquire(source)?;
    let stage = tempfile::Builder::new()
        .prefix(".aiohub-move-")
        .tempdir_in(&parent)
        .map_err(|e| format!("无法在目标位置创建临时目录：{e}"))?;
    let mut files = Vec::new();
    let mut total = 0;
    for entry in walkdir::WalkDir::new(source).min_depth(1) {
        let entry = entry.map_err(|e| format!("无法读取原目录：{e}"))?;
        let relative = entry.path().strip_prefix(source).unwrap();
        if relative == Path::new(".aiohub-data.lock") || relative == Path::new("control.json") {
            continue;
        }
        let meta = fs::symlink_metadata(entry.path())
            .map_err(|e| format!("无法读取 {}：{e}", relative.display()))?;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(format!(
                "请先处理目录中的链接或云端占位文件：{}",
                relative.display()
            ));
        }
        if meta.is_dir() {
            fs::create_dir(stage.path().join(relative))
                .map_err(|e| format!("无法创建 {}：{e}", relative.display()))?;
        } else {
            total += meta.len();
            files.push((relative.to_owned(), meta.len()));
        }
        if files.len().is_multiple_of(256) {
            progress(0, 0)?;
        }
    }
    if fs2::available_space(&parent).is_ok_and(|free| free < total) {
        return Err(format!(
            "目标磁盘空间不足，迁移需要约 {} MiB",
            total.div_ceil(1024 * 1024)
        ));
    }
    let mut done = 0;
    for (relative, size) in files {
        progress(done, total)?;
        let src = source.join(&relative);
        let dest = stage.path().join(&relative);
        // WebView2 child processes can briefly hold files after their host exits.
        let mut retries = 0;
        let copied = loop {
            match fs::copy(&src, &dest) {
                Ok(n) => break n,
                Err(e) if matches!(e.raw_os_error(), Some(32 | 33)) && retries < 20 => {
                    retries += 1;
                    std::thread::sleep(Duration::from_millis(250));
                }
                Err(e) => return Err(format!("无法复制 {}：{e}", relative.display())),
            }
        };
        if copied != size {
            return Err(format!(
                "文件在复制期间发生变化：{}，请重试",
                relative.display()
            ));
        }
        done += copied;
    }
    progress(done, total)?;
    let target = validate_parent(source, &parent)?.join(DIRECTORY);
    fs::rename(stage.path(), &target).map_err(|e| format!("无法启用新目录：{e}"))?;
    let _ = stage.keep();
    commit(&target)
}

struct Progress(IProgressDialog);
impl Progress {
    fn start() -> Result<Self, String> {
        unsafe {
            let dialog: IProgressDialog =
                CoCreateInstance(&CLSID_ProgressDialog, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| e.to_string())?;
            let progress = Self(dialog);
            progress
                .0
                .SetTitle(w!("AIO Hub · 迁移应用数据"))
                .map_err(|e| e.to_string())?;
            progress
                .0
                .SetLine(1, w!("正在统计文件…"), false, None)
                .map_err(|e| e.to_string())?;
            progress
                .0
                .StartProgressDialog(None, None, PROGDLG_AUTOTIME, None)
                .map_err(|e| e.to_string())?;
            Ok(progress)
        }
    }
    fn update(&self, done: u64, total: u64) -> Result<(), String> {
        unsafe {
            if self.0.HasUserCancelled().as_bool() {
                return Err("已取消迁移。".into());
            }
            if total > 0 {
                if done == 0 {
                    let _ =
                        self.0
                            .SetLine(1, w!("正在复制应用数据，完成后将自动启动…"), false, None);
                }
                let _ = self.0.SetProgress64(done, total);
            }
        }
        Ok(())
    }
}
impl Drop for Progress {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.StopProgressDialog();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switches_only_after_the_full_tree_is_published_and_preserves_the_source() {
        let source = tempfile::tempdir().unwrap();
        let parent = tempfile::tempdir().unwrap();
        let original = source.path();
        let samples = [
            "assets/.catalog/assets.jsonl",
            "llm-chat/session-repository.sqlite-wal",
            "webview2-profile/EBWebView/Default/Preferences",
            "chat-workspaces/示例/工作稿.txt",
        ];
        for name in samples {
            let file = original.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, name).unwrap();
        }
        fs::write(original.join("control.json"), "temporary").unwrap();
        let mut published = None;
        migrate(
            original,
            parent.path(),
            |_, _| Ok(()),
            |dest| {
                for name in samples {
                    assert_eq!(fs::read_to_string(dest.join(name)).unwrap(), name);
                }
                assert!(!dest.join("control.json").exists());
                published = Some(dest.to_owned());
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(published.unwrap(), parent.path().join(DIRECTORY));
        for name in samples {
            assert_eq!(fs::read_to_string(original.join(name)).unwrap(), name);
        }
    }

    #[test]
    fn cancellation_discards_only_staging_and_allows_retry() {
        let source = tempfile::tempdir().unwrap();
        let parent = tempfile::tempdir().unwrap();
        fs::write(source.path().join("example"), "original").unwrap();
        let cancelled = migrate(
            source.path(),
            parent.path(),
            |done, _| {
                if done > 0 {
                    return Err("cancel".into());
                }
                Ok(())
            },
            |_| panic!("cancelled copy must not switch roots"),
        );
        assert_eq!(cancelled.unwrap_err(), "cancel");
        assert_eq!(fs::read_dir(parent.path()).unwrap().count(), 0);
        migrate(source.path(), parent.path(), |_, _| Ok(()), |_| Ok(())).unwrap();
        assert_eq!(
            fs::read_to_string(parent.path().join(DIRECTORY).join("example")).unwrap(),
            "original"
        );
    }

    #[test]
    fn rejects_an_active_source_nested_destination_or_existing_library() {
        let source = tempfile::tempdir().unwrap();
        let parent = tempfile::tempdir().unwrap();
        let attempt = |dest| {
            migrate(
                source.path(),
                dest,
                |_, _| Ok(()),
                |_| panic!("must not switch"),
            )
        };
        let owner = DataDirectoryLock::acquire(source.path()).unwrap();
        assert!(attempt(parent.path()).is_err());
        drop(owner);
        let nested = source.path().join("workspace");
        fs::create_dir(&nested).unwrap();
        assert!(attempt(&nested).is_err());
        let target = parent.path().join(DIRECTORY);
        fs::create_dir(&target).unwrap();
        fs::write(target.join("original"), "keep").unwrap();
        assert!(attempt(parent.path()).is_err());
        assert_eq!(fs::read_to_string(target.join("original")).unwrap(), "keep");
    }
}
