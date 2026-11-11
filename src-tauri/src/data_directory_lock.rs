// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use fs2::FileExt;
use std::{
    fs::{self, File, OpenOptions},
    path::Path,
};

/// The stable lock file must never be unlinked while a host owns its handle.
/// Both desktop hosts use this implementation, including portable and debug builds.
pub struct DataDirectoryLock {
    _file: File,
}
impl DataDirectoryLock {
    pub fn acquire(root: &Path) -> Result<Self, String> {
        fs::create_dir_all(root).map_err(|error| format!("无法创建数据目录：{error}"))?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(root.join(".aiohub-data.lock"))
            .map_err(|error| format!("无法打开数据目录独占锁：{error}"))?;
        file.try_lock_exclusive().map_err(|error| {
            if error.raw_os_error() == fs2::lock_contended_error().raw_os_error() {
                "该数据目录已被另一个实例使用，请关闭该实例，或选择其他数据目录后重试".to_string()
            } else {
                format!("无法锁定数据目录，请检查目录权限后重试：{error}")
            }
        })?;
        Ok(Self { _file: file })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        process::{Command, Stdio},
    };

    #[test]
    #[ignore = "subprocess entry point"]
    fn child_owner() {
        let root = std::env::var_os("AIO_LOCK_TEST_ROOT").unwrap();
        let _guard = DataDirectoryLock::acquire(Path::new(&root)).unwrap();
        println!("LOCKED");
        std::io::stdout().flush().unwrap();
        let mut input = String::new();
        std::io::stdin().read_line(&mut input).unwrap();
    }

    #[test]
    fn excludes_another_host_and_releases_after_process_death() {
        let temp = tempfile::tempdir().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                &format!(
                    "{}::child_owner",
                    module_path!().split_once("::").unwrap().1
                ),
                "--ignored",
                "--nocapture",
            ])
            .env("AIO_LOCK_TEST_ROOT", temp.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        loop {
            assert_ne!(
                output.read_line(&mut line).unwrap(),
                0,
                "child failed to acquire lock"
            );
            if line.trim() == "LOCKED" {
                break;
            }
            line.clear();
        }
        let conflict = DataDirectoryLock::acquire(temp.path()).err().unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(conflict.contains("该数据目录已被另一个实例使用"));
        let _guard = DataDirectoryLock::acquire(temp.path()).unwrap();
    }

    #[test]
    fn independent_directories_and_reacquisition_work() {
        let temp = tempfile::tempdir().unwrap();
        let first = DataDirectoryLock::acquire(temp.path()).unwrap();
        let _second = DataDirectoryLock::acquire(&temp.path().join("other")).unwrap();
        assert!(DataDirectoryLock::acquire(&temp.path().join(".")).is_err());
        drop(first);
        assert!(DataDirectoryLock::acquire(temp.path()).is_ok());
    }
}
