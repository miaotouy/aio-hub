// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use super::{invalid, unsupported, Handle};
use std::{
    ffi::c_void,
    fs::File,
    io,
    os::windows::{fs::MetadataExt, io::AsRawHandle},
    ptr,
};
#[link(name = "kernel32")]
extern "system" {
    fn DeviceIoControl(
        file: Handle,
        code: u32,
        input: *const c_void,
        input_size: u32,
        output: *mut c_void,
        output_size: u32,
        returned: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
}
#[repr(C)]
#[derive(Default)]
struct Information {
    checksum: u16,
    reserved: u16,
    flags: u32,
    chunk_size: u32,
    cluster_size: u32,
}
#[repr(C)]
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct State {
    checksum: u16,
    reserved: u16,
    flags: u32,
}
impl State {
    fn query(file: &File) -> io::Result<Option<Self>> {
        let mut value = Information::default();
        let mut returned = 0;
        if unsafe {
            DeviceIoControl(
                file.as_raw_handle(),
                0x9027c,
                ptr::null(),
                0,
                (&mut value as *mut Information).cast(),
                std::mem::size_of::<Information>() as u32,
                &mut returned,
                ptr::null_mut(),
            )
        } == 0
        {
            let error = io::Error::last_os_error();
            // A volume without integrity support must not silently discard an enabled stream.
            if matches!(error.raw_os_error(), Some(1 | 50))
                && file.metadata()?.file_attributes() & 0x8000 == 0
            {
                return Ok(None);
            }
            return Err(error);
        }
        if returned as usize != std::mem::size_of::<Information>() || value.reserved != 0 {
            return Err(invalid("Invalid file integrity information"));
        }
        // Preserve the algorithms named by the Windows SDK; unfamiliar policy needs explicit support.
        if value.checksum > 5 || value.flags & !1 != 0 || (value.checksum == 0 && value.flags != 0)
        {
            return Err(unsupported("This file has an unsupported integrity policy"));
        }
        Ok(Some(Self {
            checksum: value.checksum,
            reserved: 0,
            flags: value.flags,
        }))
    }
    pub(super) fn capture(file: &File) -> io::Result<Self> {
        Ok(Self::query(file)?.unwrap_or_default())
    }
    pub(super) fn apply(&self, file: &File) -> io::Result<()> {
        let Some(current) = Self::query(file)? else {
            return if *self == Self::default() {
                Ok(())
            } else {
                Err(unsupported(
                    "Destination cannot preserve the source integrity policy",
                ))
            };
        };
        if current == *self {
            return Ok(());
        }
        let mut returned = 0;
        if unsafe {
            DeviceIoControl(
                file.as_raw_handle(),
                0x9c280,
                (self as *const Self).cast(),
                std::mem::size_of::<Self>() as u32,
                ptr::null_mut(),
                0,
                &mut returned,
                ptr::null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        if Self::query(file)?.as_ref() != Some(self) {
            return Err(invalid("File integrity policy verification failed"));
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::MetadataSnapshot;
    use std::{fs, os::windows::ffi::OsStrExt, path::PathBuf};
    #[link(name = "kernel32")]
    extern "system" {
        fn SetFileAttributesW(path: *const u16, attributes: u32) -> i32;
    }
    #[test]
    #[ignore = "requires an isolated ReFS directory in AIO_FILE_METADATA_REFS_ROOT"]
    fn preserves_refs_integrity_and_directory_inheritance() {
        let root = PathBuf::from(
            std::env::var_os("AIO_FILE_METADATA_REFS_ROOT").expect("ReFS fixture root"),
        );
        assert!(root.is_absolute());
        let dir = tempfile::tempdir_in(root).unwrap();
        let source = dir.path().join("source");
        let target = dir.path().join("target");
        fs::write(&source, b"source body").unwrap();
        fs::write(&target, b"independent target body").unwrap();
        let source_file = super::super::open(&source, true).unwrap();
        State {
            checksum: 1,
            reserved: 0,
            flags: 1,
        }
        .apply(&source_file)
        .unwrap();
        drop(source_file);
        let name: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let attributes = fs::metadata(&source).unwrap().file_attributes();
        assert_ne!(
            unsafe { SetFileAttributesW(name.as_ptr(), attributes | 0x20000) },
            0
        );
        let snapshot = MetadataSnapshot::capture(&source).unwrap();
        snapshot.apply(&target).unwrap();
        assert_eq!(
            State::capture(&super::super::open(&target, false).unwrap()).unwrap(),
            State {
                checksum: 1,
                reserved: 0,
                flags: 1
            }
        );
        assert_eq!(fs::read(&target).unwrap(), b"independent target body");
        assert_eq!(snapshot, MetadataSnapshot::capture(&target).unwrap());
        assert_ne!(
            fs::metadata(&target).unwrap().file_attributes() & 0x20000,
            0
        );
        let other = tempfile::tempdir().unwrap();
        let incompatible = other.path().join("target");
        fs::write(&incompatible, b"keep incompatible body").unwrap();
        assert_eq!(
            snapshot.apply(&incompatible).unwrap_err().kind(),
            io::ErrorKind::Unsupported
        );
        assert_eq!(fs::read(&incompatible).unwrap(), b"keep incompatible body");
        // A plain source must also clear a policy inherited by the new destination.
        State::default()
            .apply(&super::super::open(&source, true).unwrap())
            .unwrap();
        MetadataSnapshot::capture(&source)
            .unwrap()
            .apply(&target)
            .unwrap();
        assert_eq!(
            State::capture(&super::super::open(&target, false).unwrap()).unwrap(),
            State::default()
        );
        let source_dir = dir.path().join("source-dir");
        let target_dir = dir.path().join("target-dir");
        fs::create_dir(&source_dir).unwrap();
        fs::create_dir(&target_dir).unwrap();
        State {
            checksum: 1,
            reserved: 0,
            flags: 0,
        }
        .apply(&super::super::open(&source_dir, true).unwrap())
        .unwrap();
        MetadataSnapshot::capture(&source_dir)
            .unwrap()
            .apply(&target_dir)
            .unwrap();
        let child = target_dir.join("child");
        fs::write(&child, b"inherited checksum").unwrap();
        assert_eq!(
            State::capture(&super::super::open(&child, false).unwrap()).unwrap(),
            State {
                checksum: 1,
                reserved: 0,
                flags: 0
            }
        );
    }
}
