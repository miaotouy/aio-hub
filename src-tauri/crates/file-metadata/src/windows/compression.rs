// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use super::{integrity, invalid, sparse, unsupported, Handle};
use std::{
    ffi::c_void,
    fs::File,
    io,
    os::windows::{
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle},
    },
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
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *const u16,
}
#[repr(C)]
struct ObjectAttributes {
    length: u32,
    root: Handle,
    name: *const UnicodeString,
    attributes: u32,
    security: *const c_void,
    quality: *const c_void,
}
#[repr(C)]
struct IoStatus {
    status: isize,
    information: usize,
}
#[link(name = "ntdll")]
extern "system" {
    fn NtOpenFile(
        file: *mut Handle,
        access: u32,
        attributes: *const ObjectAttributes,
        status: *mut IoStatus,
        share: u32,
        options: u32,
    ) -> i32;
    fn RtlNtStatusToDosError(status: i32) -> u32;
}
/** Open an existing named data stream relative to the owned file handle, including after a rename. */
pub(super) fn open_stream(file: &File, encoded: &[u8], write: bool) -> io::Result<File> {
    let suffix: Vec<u16> = ":$DATA".encode_utf16().collect();
    let (words, remainder) = encoded.as_chunks::<2>();
    let name: Vec<u16> = words.iter().map(|part| u16::from_le_bytes(*part)).collect();
    if !remainder.is_empty()
        || encoded.len() > u16::MAX as usize
        || name.len() <= suffix.len() + 1
        || name.first() != Some(&58)
        || !name.ends_with(&suffix)
        || name.iter().any(|c| [0, 47, 92].contains(c))
    {
        return Err(invalid("Invalid named data stream"));
    }
    let name = UnicodeString {
        length: encoded.len() as u16,
        maximum_length: encoded.len() as u16,
        buffer: name.as_ptr(),
    };
    let attributes = ObjectAttributes {
        length: std::mem::size_of::<ObjectAttributes>() as u32,
        root: file.as_raw_handle(),
        name: &name,
        attributes: 0x40,
        security: ptr::null(),
        quality: ptr::null(),
    };
    let mut handle = ptr::null_mut();
    let mut status = IoStatus {
        status: 0,
        information: 0,
    };
    // Synchronous, backup-intent, open-reparse-point; only data and attribute rights are required.
    let result = unsafe {
        NtOpenFile(
            &mut handle,
            0x100081 | if write { 2 } else { 0 },
            &attributes,
            &mut status,
            7,
            0x204020,
        )
    };
    if result < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(result) } as i32,
        ));
    }
    Ok(unsafe { File::from_raw_handle(handle) })
}
pub(super) fn capture(file: &File) -> io::Result<u16> {
    let attrs = file.metadata()?.file_attributes();
    if attrs & (0x4000 | 0x1000 | 0x40000 | 0x400000) != 0 {
        return Err(unsupported(
            "Encrypted, offline or recall storage requires a native storage-preserving transfer",
        ));
    }
    if attrs & 0x800 == 0 {
        return Ok(0);
    }
    let mut format = 0u16;
    let mut returned = 0;
    if unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            0x9003c,
            ptr::null(),
            0,
            (&mut format as *mut u16).cast(),
            2,
            &mut returned,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    if returned != 2 {
        return Err(invalid("Invalid compression state"));
    }
    if ![0, 2].contains(&format) {
        return Err(unsupported("Unsupported file compression format"));
    }
    Ok(format)
}
pub(super) fn apply(file: &File, format: u16) -> io::Result<()> {
    if capture(file)? == format {
        return Ok(());
    }
    let mut returned = 0;
    if unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            0x9c040,
            (&format as *const u16).cast(),
            2,
            ptr::null_mut(),
            0,
            &mut returned,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct State {
    format: u16,
    integrity: integrity::State,
    sparse: sparse::State,
}
impl State {
    pub(super) fn capture(file: &File) -> io::Result<Self> {
        Ok(Self {
            format: capture(file)?,
            integrity: integrity::State::capture(file)?,
            sparse: sparse::State::capture(file)?,
        })
    }
    pub(super) fn budget(&self) -> usize {
        self.sparse.budget()
    }
    pub(super) fn apply(&self, file: &File) -> io::Result<()> {
        self.integrity.apply(file)?;
        if self.sparse.is_sparse() {
            apply(file, 0)?;
        }
        self.sparse.apply(file)?;
        apply(file, self.format)
    }
}
