// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use super::{invalid, MAX_BYTES};
use std::{
    collections::BTreeMap,
    ffi::CString,
    fs::{File, OpenOptions},
    io,
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::Path,
};
pub fn open(path: &Path, write: bool) -> io::Result<File> {
    let flags = libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
    // Directory metadata is changed through its descriptor; a read-only descriptor is sufficient.
    let _ = write;
    OpenOptions::new().read(true).custom_flags(flags).open(path)
}
#[derive(Debug, PartialEq, Eq)]
pub struct Metadata {
    mode: u32,
    uid: u32,
    gid: u32,
    attrs: BTreeMap<Vec<u8>, Vec<u8>>,
    #[cfg(target_os = "macos")]
    acl: Option<Vec<u8>>,
}
fn result(value: libc::c_int) -> io::Result<()> {
    if value < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
#[cfg(target_os = "linux")]
unsafe fn list(fd: libc::c_int, data: *mut libc::c_char, size: usize) -> libc::ssize_t {
    libc::flistxattr(fd, data, size)
}
#[cfg(target_os = "macos")]
unsafe fn list(fd: libc::c_int, data: *mut libc::c_char, size: usize) -> libc::ssize_t {
    libc::flistxattr(fd, data, size, 0)
}
#[cfg(target_os = "linux")]
unsafe fn get(
    fd: libc::c_int,
    name: *const libc::c_char,
    data: *mut libc::c_void,
    size: usize,
) -> libc::ssize_t {
    libc::fgetxattr(fd, name, data, size)
}
#[cfg(target_os = "macos")]
unsafe fn get(
    fd: libc::c_int,
    name: *const libc::c_char,
    data: *mut libc::c_void,
    size: usize,
) -> libc::ssize_t {
    libc::fgetxattr(fd, name, data, size, 0, 0)
}
#[cfg(target_os = "linux")]
unsafe fn set(fd: libc::c_int, name: *const libc::c_char, data: &[u8]) -> libc::c_int {
    libc::fsetxattr(fd, name, data.as_ptr().cast(), data.len(), 0)
}
#[cfg(target_os = "macos")]
unsafe fn set(fd: libc::c_int, name: *const libc::c_char, data: &[u8]) -> libc::c_int {
    libc::fsetxattr(fd, name, data.as_ptr().cast(), data.len(), 0, 0)
}
#[cfg(target_os = "linux")]
unsafe fn remove(fd: libc::c_int, name: *const libc::c_char) -> libc::c_int {
    libc::fremovexattr(fd, name)
}
#[cfg(target_os = "macos")]
unsafe fn remove(fd: libc::c_int, name: *const libc::c_char) -> libc::c_int {
    libc::fremovexattr(fd, name, 0)
}
fn attrs(file: &File) -> io::Result<BTreeMap<Vec<u8>, Vec<u8>>> {
    let fd = file.as_raw_fd();
    let count = unsafe { list(fd, std::ptr::null_mut(), 0) };
    if count < 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ENOTSUP) {
            return Ok(BTreeMap::new());
        }
        return Err(error);
    }
    if count as usize > MAX_BYTES {
        return Err(invalid(
            "Extended attribute names exceed the metadata budget",
        ));
    }
    let mut names = vec![0u8; count as usize];
    let size = unsafe { list(fd, names.as_mut_ptr().cast(), names.len()) };
    if size < 0 {
        return Err(io::Error::last_os_error());
    }
    if size as usize != names.len() {
        return Err(invalid("Extended attribute names changed during capture"));
    }
    let mut out = BTreeMap::new();
    let mut bytes = names.len();
    for name in names
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty())
    {
        let key = CString::new(name).map_err(|_| invalid("Invalid extended attribute name"))?;
        let size = unsafe { get(fd, key.as_ptr(), std::ptr::null_mut(), 0) };
        if size < 0 {
            return Err(io::Error::last_os_error());
        }
        bytes = bytes
            .checked_add(size as usize)
            .ok_or_else(|| invalid("Extended attribute size overflow"))?;
        if bytes > MAX_BYTES {
            return Err(invalid("Extended attributes exceed the metadata budget"));
        }
        let mut value = vec![0u8; size as usize];
        let actual = unsafe { get(fd, key.as_ptr(), value.as_mut_ptr().cast(), value.len()) };
        if actual < 0 {
            return Err(io::Error::last_os_error());
        }
        if actual != size {
            return Err(invalid("Extended attribute changed during capture"));
        }
        out.insert(name.to_vec(), value);
    }
    Ok(out)
}
impl Metadata {
    pub fn matches(&self, actual: &Self) -> bool {
        self == actual
    }
    pub fn capture(file: &File) -> io::Result<Self> {
        let stat = file.metadata()?;
        let metadata = Self {
            mode: stat.mode() & 0o7777,
            uid: stat.uid(),
            gid: stat.gid(),
            attrs: attrs(file)?,
            #[cfg(target_os = "macos")]
            acl: mac_acl::capture(file)?,
        };
        #[cfg(target_os = "macos")]
        {
            let bytes = metadata
                .attrs
                .iter()
                .map(|(key, value)| key.len() + 1 + value.len())
                .sum::<usize>()
                + metadata.acl.as_ref().map_or(0, Vec::len);
            if bytes > MAX_BYTES {
                return Err(invalid(
                    "ACL and extended attributes exceed the metadata budget",
                ));
            }
        }
        Ok(metadata)
    }
    pub fn apply(&self, file: &File) -> io::Result<()> {
        let fd = file.as_raw_fd();
        let current = file.metadata()?;
        if current.uid() != self.uid || current.gid() != self.gid {
            result(unsafe { libc::fchown(fd, self.uid, self.gid) })?;
        }
        result(unsafe { libc::fchmod(fd, self.mode as libc::mode_t) })?;
        for key in attrs(file)?.keys() {
            if !self.attrs.contains_key(key) {
                let name = CString::new(key.as_slice()).unwrap();
                result(unsafe { remove(fd, name.as_ptr()) })?;
            }
        }
        let current_attrs = attrs(file)?;
        for (key, value) in &self.attrs {
            if current_attrs.get(key) != Some(value) {
                let name = CString::new(key.as_slice()).unwrap();
                result(unsafe { set(fd, name.as_ptr(), value) })?;
            }
        }
        #[cfg(target_os = "macos")]
        mac_acl::apply(file, self.acl.as_deref())?;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::MetadataSnapshot;
    use std::{fs, os::unix::fs::PermissionsExt};
    #[test]
    fn preserves_binary_and_empty_attributes_owner_mode_and_removes_inherited_extras() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        fs::write(&source, b"old").unwrap();
        fs::write(&target, b"new").unwrap();
        fs::set_permissions(&source, fs::Permissions::from_mode(0o640)).unwrap();
        for (path, name, value) in [
            (&source, "user.aio-test", vec![0, 255, 1, 2]),
            (&source, "user.aio-empty", vec![]),
            (&target, "user.aio-extra", b"remove".to_vec()),
        ] {
            let file = open(path, false).unwrap();
            let key = CString::new(name).unwrap();
            result(unsafe { set(file.as_raw_fd(), key.as_ptr(), &value) }).unwrap();
        }
        let before = MetadataSnapshot::capture(&source).unwrap();
        before.apply(&target).unwrap();
        assert_eq!(MetadataSnapshot::capture(&target).unwrap(), before);
        assert_eq!(fs::read(target).unwrap(), b"new");
    }
}

#[cfg(target_os = "macos")]
mod mac_acl {
    use super::*;
    use std::ffi::{c_void, CStr};
    extern "C" {
        fn acl_get_fd_np(fd: libc::c_int, kind: libc::c_int) -> *mut c_void;
        fn acl_set_fd_np(fd: libc::c_int, acl: *mut c_void, kind: libc::c_int) -> libc::c_int;
        fn acl_to_text(acl: *mut c_void, size: *mut libc::ssize_t) -> *mut libc::c_char;
        fn acl_from_text(text: *const libc::c_char) -> *mut c_void;
        fn acl_init(count: libc::c_int) -> *mut c_void;
        fn acl_free(acl: *mut c_void) -> libc::c_int;
    }
    const EXTENDED: libc::c_int = 0x100;
    pub fn capture(file: &File) -> io::Result<Option<Vec<u8>>> {
        unsafe {
            let acl = acl_get_fd_np(file.as_raw_fd(), EXTENDED);
            if acl.is_null() {
                let error = io::Error::last_os_error();
                return if error.raw_os_error() == Some(libc::ENOENT)
                    || error.raw_os_error() == Some(libc::ENOTSUP)
                {
                    Ok(None)
                } else {
                    Err(error)
                };
            }
            let mut size = 0;
            let text = acl_to_text(acl, &mut size);
            acl_free(acl);
            if text.is_null() {
                return Err(io::Error::last_os_error());
            }
            let value = if size < 0 || size as usize > MAX_BYTES {
                Err(invalid("ACL exceeds metadata budget"))
            } else {
                Ok(Some(CStr::from_ptr(text).to_bytes().to_vec()))
            };
            acl_free(text.cast());
            value
        }
    }
    pub fn apply(file: &File, value: Option<&[u8]>) -> io::Result<()> {
        if capture(file)?.as_deref() == value {
            return Ok(());
        }
        let text = value
            .map(CString::new)
            .transpose()
            .map_err(|_| invalid("Invalid ACL text"))?;
        unsafe {
            let acl = match text {
                Some(text) => acl_from_text(text.as_ptr()),
                None => acl_init(0),
            };
            if acl.is_null() {
                return Err(io::Error::last_os_error());
            }
            let outcome = result(acl_set_fd_np(file.as_raw_fd(), acl, EXTENDED));
            acl_free(acl);
            outcome
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_acl_tests {
    use super::*;
    use crate::MetadataSnapshot;
    #[test]
    fn preserves_named_posix_access_and_directory_default_acls() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        std::fs::create_dir(&source).unwrap();
        std::fs::create_dir(&target).unwrap();
        let mut acl = 2u32.to_le_bytes().to_vec();
        for (tag, permissions, id) in [
            (1u16, 7u16, u32::MAX),
            (2, 4, 65534),
            (4, 0, u32::MAX),
            (16, 4, u32::MAX),
            (32, 0, u32::MAX),
        ] {
            acl.extend(tag.to_le_bytes());
            acl.extend(permissions.to_le_bytes());
            acl.extend(id.to_le_bytes());
        }
        let file = open(&source, false).unwrap();
        for attribute in ["system.posix_acl_access", "system.posix_acl_default"] {
            result(unsafe {
                set(
                    file.as_raw_fd(),
                    CString::new(attribute).unwrap().as_ptr(),
                    &acl,
                )
            })
            .unwrap();
        }
        let before = MetadataSnapshot::capture(&source).unwrap();
        before.apply(&target).unwrap();
        assert_eq!(MetadataSnapshot::capture(&target).unwrap(), before);
        std::fs::write(target.join("inherited"), b"body").unwrap();
        assert!(attrs(&open(&target.join("inherited"), false).unwrap())
            .unwrap()
            .contains_key(b"system.posix_acl_access".as_slice()));
    }
}
