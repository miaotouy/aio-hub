// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
//! Bounded, handle-based metadata preservation. File bodies and file identity are owned by the caller.
use std::{fs::File, io, path::Path};
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
#[cfg(unix)]
use unix as platform;
#[cfg(windows)]
use windows as platform;

/// The file's protected audit policy requires a handle with ACCESS_SYSTEM_SECURITY.
#[derive(Debug)]
pub struct AuditAccessRequired;
impl std::fmt::Display for AuditAccessRequired {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(
            "Preserving a protected audit policy requires audit access (SeSecurityPrivilege)",
        )
    }
}
impl std::error::Error for AuditAccessRequired {}

const MAX_BYTES: usize = 8 * 1024 * 1024;
fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
fn unsupported(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, message)
}
/// Check the old target's filesystem before any guarded replacement can displace it.
pub fn assert_replacement_supported(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        platform::assert_replacement_supported(&platform::open(path, false)?)
    }
    #[cfg(unix)]
    {
        let _ = path;
        Ok(())
    }
}
#[derive(Debug, PartialEq, Eq)]
pub struct MetadataSnapshot {
    data: platform::Metadata,
}
impl MetadataSnapshot {
    pub fn capture(path: &Path) -> io::Result<Self> {
        let file = platform::open(path, false)?;
        Self::from_file(&file)
    }
    pub fn from_file(file: &File) -> io::Result<Self> {
        let info = file.metadata()?;
        if !info.is_file() && !info.is_dir() {
            return Err(unsupported(
                "Only regular files and directories support metadata transfer",
            ));
        }
        Ok(Self {
            data: platform::Metadata::capture(file)?,
        })
    }
    pub fn apply(&self, path: &Path) -> io::Result<()> {
        let file = platform::open(path, true)?;
        self.data.apply(&file)?;
        if !self.data.matches(&platform::Metadata::capture(&file)?) {
            return Err(invalid("File metadata verification failed"));
        }
        if file.metadata()?.is_file() {
            file.sync_all()?;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn copies_metadata_without_overwriting_the_body() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        fs::write(&source, b"original").unwrap();
        fs::write(&target, b"edited body").unwrap();
        let snapshot = MetadataSnapshot::capture(&source).unwrap();
        snapshot.apply(&target).unwrap();
        assert_eq!(MetadataSnapshot::capture(&target).unwrap(), snapshot);
        assert_eq!(fs::read(&target).unwrap(), b"edited body");
        assert_eq!(fs::read(&source).unwrap(), b"original");
    }
    #[test]
    fn copies_directory_metadata_without_touching_children() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(target.join("child"), b"keep").unwrap();
        MetadataSnapshot::capture(&source)
            .unwrap()
            .apply(&target)
            .unwrap();
        assert_eq!(fs::read(target.join("child")).unwrap(), b"keep");
    }
    #[cfg(unix)]
    #[test]
    fn refuses_a_symlink_instead_of_mutating_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target");
        let link = dir.path().join("link");
        fs::write(&target, b"keep").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(MetadataSnapshot::capture(&link).is_err());
        assert_eq!(fs::read(target).unwrap(), b"keep");
    }
}
