// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use super::{invalid, Handle};
use std::{
    ffi::c_void,
    fs::File,
    io,
    os::windows::io::{AsRawHandle, FromRawHandle},
    ptr,
};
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
/** Inspect a named data stream relative to the owned file handle. */
pub(super) fn open(file: &File, encoded: &[u8]) -> io::Result<File> {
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
    let result =
        unsafe { NtOpenFile(&mut handle, 0x100081, &attributes, &mut status, 7, 0x204020) };
    if result < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(result) } as i32,
        ));
    }
    Ok(unsafe { File::from_raw_handle(handle) })
}
