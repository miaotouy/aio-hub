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
mod compression;
type Handle = *mut c_void;
#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> Handle;
    fn GetCurrentThread() -> Handle;
    fn CloseHandle(handle: Handle) -> i32;
    fn GetLastError() -> u32;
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
#[repr(C)]
struct Luid {
    low: u32,
    high: i32,
}
#[repr(C)]
struct TokenPrivileges {
    count: u32,
    luid: Luid,
    attributes: u32,
}
#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    fn OpenThreadToken(thread: Handle, access: u32, as_self: i32, token: *mut Handle) -> i32;
    fn DuplicateTokenEx(
        token: Handle,
        access: u32,
        attributes: *const c_void,
        level: u32,
        kind: u32,
        duplicate: *mut Handle,
    ) -> i32;
    fn LookupPrivilegeValueW(system: *const u16, name: *const u16, luid: *mut Luid) -> i32;
    fn AdjustTokenPrivileges(
        token: Handle,
        disable_all: i32,
        state: *const TokenPrivileges,
        length: u32,
        previous: *mut c_void,
        required: *mut u32,
    ) -> i32;
    fn SetThreadToken(thread: *const Handle, token: Handle) -> i32;
}
struct Token(Handle);
impl Drop for Token {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}
/** Audit access belongs to a temporary copy of this thread's identity, never the process token. */
struct AuditAccess {
    previous: Option<Token>,
    _temporary: Token,
}
impl AuditAccess {
    fn enter() -> io::Result<Option<Self>> {
        let mut source = ptr::null_mut();
        let had_thread = unsafe {
            OpenThreadToken(GetCurrentThread(), 0x0002 | 0x0004 | 0x0008, 1, &mut source)
        } != 0;
        if !had_thread {
            if unsafe { GetLastError() } != 1008 {
                return Err(io::Error::last_os_error());
            }
            if unsafe { OpenProcessToken(GetCurrentProcess(), 0x0002 | 0x0008, &mut source) } == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        let source = Token(source);
        let mut duplicate = ptr::null_mut();
        if unsafe {
            DuplicateTokenEx(
                source.0,
                0x0004 | 0x0008 | 0x0020,
                ptr::null(),
                2,
                2,
                &mut duplicate,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let duplicate = Token(duplicate);
        let name: Vec<u16> = "SeSecurityPrivilege\0".encode_utf16().collect();
        let mut privilege = TokenPrivileges {
            count: 1,
            luid: Luid { low: 0, high: 0 },
            attributes: 2,
        };
        if unsafe { LookupPrivilegeValueW(ptr::null(), name.as_ptr(), &mut privilege.luid) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if unsafe {
            AdjustTokenPrivileges(
                duplicate.0,
                0,
                &privilege,
                0,
                ptr::null_mut(),
                ptr::null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let error = unsafe { GetLastError() };
        if error == 1300 {
            // A standard account still captures the security descriptor readable by that identity.
            return Ok(None);
        }
        if error != 0 {
            return Err(io::Error::from_raw_os_error(error as i32));
        }
        if unsafe { SetThreadToken(ptr::null(), duplicate.0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Some(Self {
            previous: had_thread.then_some(source),
            _temporary: duplicate,
        }))
    }
}
impl Drop for AuditAccess {
    fn drop(&mut self) {
        let original = self
            .previous
            .as_ref()
            .map_or(ptr::null_mut(), |token| token.0);
        if unsafe { SetThreadToken(ptr::null(), original) } == 0 {
            // Continuing a worker under an unintended impersonation identity is unsafe.
            std::process::abort();
        }
    }
}
pub fn open(path: &Path, write: bool) -> io::Result<File> {
    let audit = AuditAccess::enter()?;
    let access = if write {
        0x80000000 | 0x40000000 | 0x40000 | 0x80000
    } else {
        0x80000000
    };
    let file = OpenOptions::new()
        .access_mode(access | if audit.is_some() { 0x01000000 } else { 0 })
        .custom_flags(0x00200000 | 0x02000000)
        .open(path);
    drop(audit);
    let file = file?;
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
struct MetadataStream {
    data: Vec<u8>,
    compression: Option<u16>,
}
#[derive(Debug, PartialEq, Eq)]
pub struct Metadata {
    creation: u64,
    attrs: u32,
    compression: u16,
    streams: Vec<MetadataStream>,
}
impl Metadata {
    pub fn capture(file: &File) -> io::Result<Self> {
        let stat = file.metadata()?;
        let attrs = stat.file_attributes();
        let compression = compression::capture(file)?;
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
                    let compression = if kind == 4 {
                        Some(compression::capture(&compression::open_stream(
                            file,
                            &encoded[20..20 + name],
                            false,
                        )?)?)
                    } else {
                        None
                    };
                    streams.push(MetadataStream {
                        data: encoded,
                        compression,
                    });
                }
                _ => return Err(unsupported("This file has an unsupported backup stream")),
            }
        }
        // Attribute order is not a filesystem contract; compare streams by their complete encoded key.
        streams.sort_by(|a, b| a.data.cmp(&b.data));
        Ok(Self {
            creation: stat.creation_time(),
            attrs: attrs & 0x2027,
            compression,
            streams,
        })
    }
    pub fn apply(&self, file: &File) -> io::Result<()> {
        // Writing alternate streams updates the main file timestamps on Windows.
        // Keep the destination body timestamps independent from copied metadata.
        let destination = file.metadata()?;
        compression::apply(file, self.compression)?;
        let mut backup = Backup {
            file,
            context: ptr::null_mut(),
            writing: true,
        };
        for stream in &self.streams {
            backup.write(&stream.data)?;
        }
        drop(backup);
        for stream in &self.streams {
            if let Some(format) = stream.compression {
                let length = u32::from_le_bytes(stream.data[16..20].try_into().unwrap()) as usize;
                let stream = compression::open_stream(file, &stream.data[20..20 + length], true)?;
                compression::apply(&stream, format)?;
                stream.sync_all()?;
            }
        }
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
    use std::{fs, io, os::windows::fs::MetadataExt};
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
    fn refuses_sparse_and_offline_storage_before_mutating_the_source() {
        let dir = tempfile::tempdir().unwrap();
        for (name, flag, command, arguments) in [
            ("sparse", 0x200, "fsutil.exe", vec!["sparse", "setflag"]),
            ("offline", 0x1000, "attrib.exe", vec!["+O"]),
        ] {
            let source = dir.path().join(name);
            let body = vec![42u8; 65536];
            fs::write(&source, &body).unwrap();
            let output = std::process::Command::new(command)
                .args(arguments)
                .arg(&source)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert_ne!(fs::metadata(&source).unwrap().file_attributes() & flag, 0);
            assert_eq!(
                MetadataSnapshot::capture(&source).unwrap_err().kind(),
                io::ErrorKind::Unsupported
            );
            assert_eq!(fs::read(&source).unwrap(), body);
        }
    }
    #[test]
    fn preserves_compression_per_stream_through_a_renamed_file_handle() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        let renamed = dir.path().join("renamed");
        fs::write(&source, b"original body").unwrap();
        fs::write(&target, b"edited body").unwrap();
        let named = |path: &std::path::Path, name: &str| format!("{}:{name}", path.display());
        fs::write(named(&source, "plain"), [0, 255, 42]).unwrap();
        fs::write(named(&source, "packed"), vec![17u8; 65536]).unwrap();
        assert!(std::process::Command::new("compact.exe")
            .args(["/C", "/I", "/Q", "/F"])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let packed = super::open(std::path::Path::new(&named(&source, "packed")), true).unwrap();
        super::compression::apply(&packed, 2).unwrap();
        assert_ne!(packed.metadata().unwrap().file_attributes() & 0x800, 0);
        drop(packed);
        let handle = super::open(&source, false).unwrap();
        fs::rename(&source, &renamed).unwrap();
        fs::write(&source, b"unrelated replacement").unwrap();
        let snapshot = MetadataSnapshot::from_file(&handle).unwrap();
        let modified = fs::metadata(&target).unwrap().modified().unwrap();
        snapshot.apply(&target).unwrap();
        assert_ne!(fs::metadata(&target).unwrap().file_attributes() & 0x800, 0);
        assert_eq!(
            super::open(std::path::Path::new(&named(&target, "plain")), false)
                .unwrap()
                .metadata()
                .unwrap()
                .file_attributes()
                & 0x800,
            0
        );
        assert_ne!(
            super::open(std::path::Path::new(&named(&target, "packed")), false)
                .unwrap()
                .metadata()
                .unwrap()
                .file_attributes()
                & 0x800,
            0
        );
        assert_eq!(fs::read(named(&target, "plain")).unwrap(), [0, 255, 42]);
        assert_eq!(
            fs::read(named(&target, "packed")).unwrap(),
            vec![17u8; 65536]
        );
        assert_eq!(fs::read(&target).unwrap(), b"edited body");
        assert_eq!(fs::read(&source).unwrap(), b"unrelated replacement");
        assert_eq!(fs::metadata(&target).unwrap().modified().unwrap(), modified);
        // A compressed named stream also survives when the unnamed body is uncompressed.
        super::compression::apply(&super::open(&renamed, true).unwrap(), 0).unwrap();
        MetadataSnapshot::from_file(&handle)
            .unwrap()
            .apply(&target)
            .unwrap();
        assert_eq!(fs::metadata(&target).unwrap().file_attributes() & 0x800, 0);
        assert_ne!(
            super::open(std::path::Path::new(&named(&target, "packed")), false)
                .unwrap()
                .metadata()
                .unwrap()
                .file_attributes()
                & 0x800,
            0
        );
        assert_eq!(fs::read(&target).unwrap(), b"edited body");
    }
    #[test]
    fn restores_directory_compression_and_clears_inherited_file_compression() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&target).unwrap();
        assert!(std::process::Command::new("compact.exe")
            .args(["/C", "/I", "/Q"])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        assert_ne!(fs::metadata(&source).unwrap().file_attributes() & 0x800, 0);
        MetadataSnapshot::capture(&source)
            .unwrap()
            .apply(&target)
            .unwrap();
        assert_ne!(fs::metadata(&target).unwrap().file_attributes() & 0x800, 0);
        let plain = dir.path().join("plain");
        fs::write(&plain, b"plain source").unwrap();
        let inherited = target.join("child");
        fs::write(&inherited, b"keep child body").unwrap();
        assert_ne!(
            fs::metadata(&inherited).unwrap().file_attributes() & 0x800,
            0
        );
        MetadataSnapshot::capture(&plain)
            .unwrap()
            .apply(&inherited)
            .unwrap();
        assert_eq!(
            fs::metadata(&inherited).unwrap().file_attributes() & 0x800,
            0
        );
        assert_eq!(fs::read(inherited).unwrap(), b"keep child body");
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

#[cfg(test)]
mod audit_tests {
    use super::*;
    use crate::MetadataSnapshot;
    #[link(name = "advapi32")]
    extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            text: *const u16,
            revision: u32,
            descriptor: *mut *mut c_void,
            size: *mut u32,
        ) -> i32;
        fn ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor: *const c_void,
            revision: u32,
            information: u32,
            text: *mut *mut u16,
            length: *mut u32,
        ) -> i32;
        fn GetSecurityDescriptorSacl(
            descriptor: *const c_void,
            present: *mut i32,
            sacl: *mut *mut c_void,
            defaulted: *mut i32,
        ) -> i32;
        fn SetSecurityInfo(
            file: Handle,
            kind: u32,
            information: u32,
            owner: *const c_void,
            group: *const c_void,
            dacl: *const c_void,
            sacl: *const c_void,
        ) -> u32;
        fn GetSecurityInfo(
            file: Handle,
            kind: u32,
            information: u32,
            owner: *mut *mut c_void,
            group: *mut *mut c_void,
            dacl: *mut *mut c_void,
            sacl: *mut *mut c_void,
            descriptor: *mut *mut c_void,
        ) -> u32;
        fn GetTokenInformation(
            token: Handle,
            class: u32,
            information: *mut c_void,
            length: u32,
            required: *mut u32,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }
    fn thread_identity() -> Option<[u8; 8]> {
        let mut token = ptr::null_mut();
        if unsafe { OpenThreadToken(GetCurrentThread(), 8, 1, &mut token) } == 0 {
            assert_eq!(unsafe { GetLastError() }, 1008);
            return None;
        }
        let token = Token(token);
        let mut buffer = [0u64; 16];
        let mut required = 0;
        assert_ne!(
            unsafe {
                GetTokenInformation(
                    token.0,
                    10,
                    buffer.as_mut_ptr().cast(),
                    std::mem::size_of_val(&buffer) as u32,
                    &mut required,
                )
            },
            0
        );
        Some(buffer[0].to_ne_bytes())
    }
    fn audit_sddl(path: &Path) -> String {
        let file = open(path, false).unwrap();
        let mut descriptor = ptr::null_mut();
        assert_eq!(
            unsafe {
                GetSecurityInfo(
                    file.as_raw_handle(),
                    1,
                    8,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    &mut descriptor,
                )
            },
            0
        );
        let mut text = ptr::null_mut();
        let mut length = 0;
        assert_ne!(
            unsafe {
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    1,
                    8,
                    &mut text,
                    &mut length,
                )
            },
            0
        );
        let result =
            unsafe { String::from_utf16(std::slice::from_raw_parts(text, length as usize - 1)) }
                .unwrap();
        unsafe {
            LocalFree(text.cast());
            LocalFree(descriptor);
        }
        result
    }
    #[test]
    #[ignore = "requires an account holding SeSecurityPrivilege"]
    fn preserves_protected_auditing_and_restores_thread_identity() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source");
        let target = directory.path().join("target");
        std::fs::write(&source, b"source body").unwrap();
        std::fs::write(&target, b"edited body").unwrap();
        let initial = thread_identity();
        {
            let _audit = AuditAccess::enter()
                .unwrap()
                .expect("SeSecurityPrivilege is unavailable");
            let text: Vec<u16> = "S:P(AU;SAFA;FR;;;WD)\0".encode_utf16().collect();
            let mut descriptor = ptr::null_mut();
            assert_ne!(
                unsafe {
                    ConvertStringSecurityDescriptorToSecurityDescriptorW(
                        text.as_ptr(),
                        1,
                        &mut descriptor,
                        ptr::null_mut(),
                    )
                },
                0
            );
            let mut sacl = ptr::null_mut();
            let mut present = 0;
            let mut defaulted = 0;
            assert_ne!(
                unsafe {
                    GetSecurityDescriptorSacl(descriptor, &mut present, &mut sacl, &mut defaulted)
                },
                0
            );
            assert_ne!(present, 0);
            let file = open(&source, true).unwrap();
            assert_eq!(
                unsafe {
                    SetSecurityInfo(
                        file.as_raw_handle(),
                        1,
                        8 | 0x40000000,
                        ptr::null(),
                        ptr::null(),
                        ptr::null(),
                        sacl,
                    )
                },
                0
            );
            unsafe {
                LocalFree(descriptor);
            }
        }
        assert_eq!(thread_identity(), initial);
        let expected = audit_sddl(&source);
        assert!(expected.contains("(AU;SAFA;"), "{expected}");
        let snapshot = MetadataSnapshot::capture(&source).unwrap();
        assert_eq!(thread_identity(), initial);
        snapshot.apply(&target).unwrap();
        assert_eq!(thread_identity(), initial);
        assert_eq!(audit_sddl(&target), expected);
        assert_eq!(std::fs::read(&target).unwrap(), b"edited body");
        {
            let _outer = AuditAccess::enter().unwrap().unwrap();
            let outer_identity = thread_identity();
            assert!(outer_identity.is_some());
            MetadataSnapshot::capture(&source).unwrap();
            assert_eq!(thread_identity(), outer_identity);
            assert!(open(&directory.path().join("missing"), false).is_err());
            assert_eq!(thread_identity(), outer_identity);
        }
        assert_eq!(thread_identity(), initial);
    }
}
