// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use super::{invalid, unsupported, MAX_BYTES};
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io,
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
    ptr,
};
type Handle = *mut c_void;
#[link(name = "kernel32")]
extern "system" {
    fn BackupRead(
        file: Handle,
        buffer: *mut u8,
        count: u32,
        read: *mut u32,
        abort: i32,
        security: i32,
        context: *mut *mut c_void,
    ) -> i32;
    fn BackupWrite(
        file: Handle,
        buffer: *const u8,
        count: u32,
        written: *mut u32,
        abort: i32,
        security: i32,
        context: *mut *mut c_void,
    ) -> i32;
    fn BackupSeek(
        file: Handle,
        low: u32,
        high: u32,
        done_low: *mut u32,
        done_high: *mut u32,
        context: *mut *mut c_void,
    ) -> i32;
    fn SetFileInformationByHandle(file: Handle, class: u32, info: *const c_void, size: u32) -> i32;
}
pub fn open(path: &Path, write: bool) -> io::Result<File> {
    let access = if write {
        0x80000000 | 0x40000000 | 0x40000 | 0x80000
    } else {
        0x80000000
    };
    let file = OpenOptions::new()
        .access_mode(access)
        .custom_flags(0x00200000 | 0x02000000)
        .open(path)?;
    if file.metadata()?.file_attributes() & 0x400 != 0 {
        return Err(unsupported(
            "Reparse points require an explicit link operation",
        ));
    }
    Ok(file)
}
struct Backup<'a> {
    file: &'a File,
    context: *mut c_void,
    writing: bool,
}
impl Drop for Backup<'_> {
    fn drop(&mut self) {
        unsafe {
            let mut count = 0;
            if self.writing {
                BackupWrite(
                    self.file.as_raw_handle(),
                    ptr::null(),
                    0,
                    &mut count,
                    1,
                    1,
                    &mut self.context,
                );
            } else {
                BackupRead(
                    self.file.as_raw_handle(),
                    ptr::null_mut(),
                    0,
                    &mut count,
                    1,
                    1,
                    &mut self.context,
                );
            }
        }
    }
}
impl Backup<'_> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let mut total = 0;
        while total < bytes.len() {
            let mut count = 0;
            if unsafe {
                BackupRead(
                    self.file.as_raw_handle(),
                    bytes[total..].as_mut_ptr(),
                    (bytes.len() - total) as u32,
                    &mut count,
                    0,
                    1,
                    &mut self.context,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            if count == 0 {
                break;
            }
            total += count as usize;
        }
        Ok(total)
    }
    fn exact(&mut self, bytes: &mut [u8]) -> io::Result<()> {
        if self.read(bytes)? != bytes.len() {
            Err(invalid("Incomplete metadata stream"))
        } else {
            Ok(())
        }
    }
    fn skip(&mut self, size: u64) -> io::Result<()> {
        if size == 0 {
            return Ok(());
        }
        let mut low = 0;
        let mut high = 0;
        if unsafe {
            BackupSeek(
                self.file.as_raw_handle(),
                size as u32,
                (size >> 32) as u32,
                &mut low,
                &mut high,
                &mut self.context,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        if ((high as u64) << 32) | low as u64 != size {
            return Err(invalid("Metadata stream changed during capture"));
        }
        Ok(())
    }
    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        let mut total = 0;
        while total < bytes.len() {
            let mut count = 0;
            if unsafe {
                BackupWrite(
                    self.file.as_raw_handle(),
                    bytes[total..].as_ptr(),
                    (bytes.len() - total) as u32,
                    &mut count,
                    0,
                    1,
                    &mut self.context,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            if count == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::WriteZero,
                    "Metadata stream write stalled",
                ));
            }
            total += count as usize;
        }
        Ok(())
    }
}
#[derive(Debug, PartialEq, Eq)]
pub struct Metadata {
    creation: u64,
    attrs: u32,
    streams: Vec<Vec<u8>>,
}
impl Metadata {
    pub fn capture(file: &File) -> io::Result<Self> {
        let stat = file.metadata()?;
        let attrs = stat.file_attributes();
        // Compressed, encrypted and sparse storage require separate volume-aware data handling.
        if attrs & (0x800 | 0x4000 | 0x200 | 0x1000 | 0x40000 | 0x400000) != 0 {
            return Err(unsupported("Compressed, encrypted or sparse files require a native storage-preserving transfer"));
        }
        let mut backup = Backup {
            file,
            context: ptr::null_mut(),
            writing: false,
        };
        let mut streams = Vec::new();
        let mut total = 0usize;
        loop {
            let mut header = [0u8; 20];
            let count = backup.read(&mut header)?;
            if count == 0 {
                break;
            }
            if count != header.len() {
                return Err(invalid("Incomplete metadata stream header"));
            }
            let kind = u32::from_le_bytes(header[0..4].try_into().unwrap());
            let size = u64::from_le_bytes(header[8..16].try_into().unwrap());
            let name = u32::from_le_bytes(header[16..20].try_into().unwrap()) as usize;
            if name > 65536 || !name.is_multiple_of(2) {
                return Err(invalid("Invalid metadata stream name"));
            }
            let mut encoded = header.to_vec();
            encoded.resize(20 + name, 0);
            backup.exact(&mut encoded[20..])?;
            match kind {
                1 | 5 | 7 | 9 => backup.skip(size)?, // Body, hardlink identity, object identity and body allocation ranges.
                2 | 3 | 4 | 6 => {
                    let size = usize::try_from(size)
                        .map_err(|_| invalid("Metadata stream is too large"))?;
                    total = total
                        .checked_add(encoded.len())
                        .and_then(|n| n.checked_add(size))
                        .ok_or_else(|| invalid("Metadata size overflow"))?;
                    if total > MAX_BYTES || streams.len() >= 4096 {
                        return Err(invalid("Metadata exceeds the transfer budget"));
                    }
                    let offset = encoded.len();
                    encoded.resize(offset + size, 0);
                    backup.exact(&mut encoded[offset..])?;
                    streams.push(encoded);
                }
                _ => return Err(unsupported("This file has an unsupported backup stream")),
            }
        }
        // Attribute order is not a filesystem contract; compare streams by their complete encoded key.
        streams.sort();
        Ok(Self {
            creation: stat.creation_time(),
            attrs: attrs & 0x2027,
            streams,
        })
    }
    pub fn apply(&self, file: &File) -> io::Result<()> {
        // Writing alternate streams updates the main file timestamps on Windows.
        // Keep the destination body timestamps independent from copied metadata.
        let destination = file.metadata()?;
        let mut backup = Backup {
            file,
            context: ptr::null_mut(),
            writing: true,
        };
        for stream in &self.streams {
            backup.write(stream)?;
        }
        drop(backup);
        #[repr(C)]
        struct BasicInfo {
            creation: i64,
            access: i64,
            write: i64,
            change: i64,
            attrs: u32,
        }
        let info = BasicInfo {
            creation: self.creation as i64,
            access: destination.last_access_time() as i64,
            write: destination.last_write_time() as i64,
            change: 0,
            attrs: self.attrs | (file.metadata()?.file_attributes() & 0x10),
        };
        if unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                0,
                (&info as *const BasicInfo).cast(),
                std::mem::size_of::<BasicInfo>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use crate::MetadataSnapshot;
    use std::fs;
    #[test]
    fn preserves_a_protected_custom_dacl_and_readonly_attributes() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        let script = dir.path().join("acl.ps1");
        fs::write(&source, b"old").unwrap();
        fs::write(&target, b"new").unwrap();
        fs::write(&script,r#"$ErrorActionPreference='Stop'; $acl=[Security.AccessControl.FileSecurity]::new(); $acl.SetAccessRuleProtection($true,$false); $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'); $acl.AddAccessRule($rule); [IO.File]::SetAccessControl($args[0],$acl)"#).unwrap();
        assert!(std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-File"])
            .arg(script)
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let mut permissions = fs::metadata(&source).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&source, permissions).unwrap();
        let snapshot = MetadataSnapshot::capture(&source).unwrap();
        snapshot.apply(&target).unwrap();
        assert_eq!(MetadataSnapshot::capture(&target).unwrap(), snapshot);
        for path in [&source, &target] {
            let mut permissions = fs::metadata(path).unwrap().permissions();
            permissions.set_readonly(false);
            fs::set_permissions(path, permissions).unwrap();
        }
    }
    #[test]
    fn preserves_alternate_stream_bytes_and_security_without_replacing_the_main_body() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        fs::write(&source, b"original").unwrap();
        fs::write(&target, b"edited").unwrap();
        fs::write(format!("{}:aio-binary", source.display()), [0, 255, 17, 42]).unwrap();
        let write_time = fs::metadata(&target).unwrap().modified().unwrap();
        let snapshot = MetadataSnapshot::capture(&source).unwrap();
        snapshot.apply(&target).unwrap();
        assert_eq!(
            fs::metadata(&target).unwrap().modified().unwrap(),
            write_time
        );
        assert_eq!(
            fs::read(format!("{}:aio-binary", target.display())).unwrap(),
            [0, 255, 17, 42]
        );
        assert_eq!(fs::read(target).unwrap(), b"edited");
    }
}
