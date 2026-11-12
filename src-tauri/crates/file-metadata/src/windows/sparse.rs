// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use super::{invalid, Handle, MAX_BYTES};
use std::{
    ffi::c_void,
    fs::File,
    io,
    os::windows::{
        fs::{FileExt, MetadataExt},
        io::AsRawHandle,
    },
    ptr,
};
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
struct Range {
    start: i64,
    length: i64,
}
#[repr(C)]
#[derive(Default)]
struct Overlapped {
    internal: usize,
    internal_high: usize,
    offset: u32,
    offset_high: u32,
    event: Handle,
}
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
    fn LockFileEx(
        file: Handle,
        flags: u32,
        reserved: u32,
        low: u32,
        high: u32,
        overlapped: *mut Overlapped,
    ) -> i32;
    fn UnlockFileEx(
        file: Handle,
        reserved: u32,
        low: u32,
        high: u32,
        overlapped: *mut Overlapped,
    ) -> i32;
}
struct Locked<'a>(&'a File);
impl<'a> Locked<'a> {
    fn enter(file: &'a File) -> io::Result<Self> {
        if unsafe {
            LockFileEx(
                file.as_raw_handle(),
                3,
                0,
                u32::MAX,
                u32::MAX,
                &mut Overlapped::default(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(file))
    }
}
impl Drop for Locked<'_> {
    fn drop(&mut self) {
        unsafe {
            UnlockFileEx(
                self.0.as_raw_handle(),
                0,
                u32::MAX,
                u32::MAX,
                &mut Overlapped::default(),
            );
        }
    }
}
fn control(file: &File, code: u32, input: *const c_void, size: u32) -> io::Result<()> {
    let mut returned = 0;
    if unsafe {
        DeviceIoControl(
            file.as_raw_handle(),
            code,
            input,
            size,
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
fn mark(file: &File, enabled: bool) -> io::Result<()> {
    let enabled = u8::from(enabled);
    control(file, 0x900c4, (&enabled as *const u8).cast(), 1)
}
fn punch(file: &File, start: u64, end: u64) -> io::Result<()> {
    // FILE_ZERO_DATA_INFORMATION stores the end offset, not a length.
    let range = Range {
        start: start as i64,
        length: end as i64,
    };
    control(file, 0x980c8, (&range as *const Range).cast(), 16)
}
/** Report unallocated intervals, retaining exact 64-bit offsets with bounded paged queries. */
fn holes(file: &File) -> io::Result<Vec<Range>> {
    let end =
        i64::try_from(file.metadata()?.len()).map_err(|_| invalid("Sparse file is too large"))?;
    let mut result = Vec::new();
    let mut cursor = 0i64;
    let mut covered = 0i64;
    while cursor < end {
        let request = Range {
            start: cursor,
            length: end - cursor,
        };
        let mut output = [Range::default(); 256];
        let mut returned = 0;
        let success = unsafe {
            DeviceIoControl(
                file.as_raw_handle(),
                0x940cf,
                (&request as *const Range).cast(),
                16,
                output.as_mut_ptr().cast(),
                std::mem::size_of_val(&output) as u32,
                &mut returned,
                ptr::null_mut(),
            )
        } != 0;
        if !success && io::Error::last_os_error().raw_os_error() != Some(234) {
            return Err(io::Error::last_os_error());
        }
        if returned as usize > std::mem::size_of_val(&output) || !returned.is_multiple_of(16) {
            return Err(invalid("Invalid sparse allocation ranges"));
        }
        let before = cursor;
        for range in &output[..returned as usize / 16] {
            if range.start < 0 || range.length <= 0 {
                return Err(invalid("Invalid sparse allocation range"));
            }
            let next = range
                .start
                .checked_add(range.length)
                .ok_or_else(|| invalid("Sparse allocation overflow"))?
                .min(end);
            if next <= cursor || range.start < covered {
                return Err(invalid("Unordered sparse allocation ranges"));
            }
            let start = range.start.min(end);
            if start > covered {
                result.push(Range {
                    start: covered,
                    length: start - covered,
                });
            }
            covered = next;
            cursor = next;
            if result.len() > MAX_BYTES / 16 {
                return Err(invalid("Sparse allocation exceeds the transfer budget"));
            }
        }
        if success {
            break;
        }
        if cursor <= before {
            return Err(invalid("Sparse allocation query stalled"));
        }
    }
    if covered < end {
        result.push(Range {
            start: covered,
            length: end - covered,
        });
    }
    Ok(result)
}
fn restore_zeroes(
    file: &File,
    start: u64,
    end: u64,
    buffer: &mut [u8],
    verify: &mut Vec<(u64, u64)>,
) -> io::Result<()> {
    fn retain(file: &File, start: u64, end: u64, verify: &mut Vec<(u64, u64)>) -> io::Result<()> {
        if verify.len() >= MAX_BYTES / 16 {
            return Err(invalid("Sparse restoration exceeds the transfer budget"));
        }
        punch(file, start, end)?;
        verify.push((start, end));
        Ok(())
    }
    let mut position = start;
    let mut zero = start;
    while position < end {
        let count = file.seek_read(
            &mut buffer[..((end - position).min(65536)) as usize],
            position,
        )?;
        if count == 0 {
            return Err(invalid("Sparse target changed during restoration"));
        }
        for &byte in &buffer[..count] {
            if byte != 0 {
                if position - zero >= 65536 {
                    retain(file, zero, position, verify)?;
                }
                zero = position + 1;
            }
            position += 1;
        }
    }
    if position > zero && (position - zero >= 65536 || zero == start) {
        retain(file, zero, position, verify)?;
    }
    Ok(())
}
#[derive(Debug, Default)]
pub(super) struct State {
    holes: Option<Vec<Range>>,
}
// Allocation follows the caller-owned body. Metadata equality compares the storage format;
// apply separately verifies the holes that remain compatible with the current target bytes.
impl PartialEq for State {
    fn eq(&self, other: &Self) -> bool {
        self.holes.is_some() == other.holes.is_some()
    }
}
impl Eq for State {}
impl State {
    pub(super) fn capture(file: &File) -> io::Result<Self> {
        Ok(Self {
            holes: if file.metadata()?.file_attributes() & 0x200 != 0 {
                Some(holes(file)?)
            } else {
                None
            },
        })
    }
    pub(super) fn is_sparse(&self) -> bool {
        self.holes.is_some()
    }
    pub(super) fn budget(&self) -> usize {
        self.holes.as_ref().map_or(0, |ranges| ranges.len() * 16)
    }
    pub(super) fn apply(&self, file: &File) -> io::Result<()> {
        let current = file.metadata()?.file_attributes() & 0x200 != 0;
        if !current && self.holes.is_none() {
            return Ok(());
        }
        let _locked = Locked::enter(file)?;
        let length = file.metadata()?.len();
        let mut buffer = vec![0u8; 65536];
        let Some(source) = &self.holes else {
            // Clearing the sparse attribute requires fully allocated logical data first.
            for range in holes(file)? {
                let mut position = range.start as u64;
                let end = position + range.length as u64;
                while position < end {
                    let count = ((end - position).min(buffer.len() as u64)) as usize;
                    let written = file.seek_write(&buffer[..count], position)?;
                    if written == 0 {
                        return Err(io::Error::new(
                            io::ErrorKind::WriteZero,
                            "Sparse materialization stalled",
                        ));
                    }
                    position += written as u64;
                }
            }
            file.sync_all()?;
            if !holes(file)?.is_empty() {
                return Err(invalid("Sparse regions could not be materialized"));
            }
            return mark(file, false);
        };
        if !current {
            mark(file, true)?;
        }
        let existing = holes(file)?;
        let mut verify = Vec::new();
        let mut existing_index = 0;
        for range in source {
            let mut start = range.start as u64;
            let end = (start + range.length as u64).min(length);
            // BackupWrite may already have restored sparse named streams. Only inspect the
            // still-allocated parts, so large logical holes never become a full-body scan.
            while existing_index < existing.len()
                && (existing[existing_index].start + existing[existing_index].length) as u64
                    <= start
            {
                existing_index += 1;
            }
            for hole in &existing[existing_index..] {
                let hole_end = (hole.start + hole.length) as u64;
                if hole.start as u64 >= end {
                    break;
                }
                if start < hole.start as u64 {
                    restore_zeroes(
                        file,
                        start,
                        (hole.start as u64).min(end),
                        &mut buffer,
                        &mut verify,
                    )?;
                }
                start = start.max(hole_end);
                if start >= end {
                    break;
                }
            }
            if start < end {
                restore_zeroes(file, start, end, &mut buffer, &mut verify)?;
            }
        }
        file.sync_all()?;
        let actual = holes(file)?;
        let mut actual_index = 0;
        for (start, end) in verify {
            let start = start.div_ceil(65536) * 65536;
            let end = end / 65536 * 65536;
            while actual_index < actual.len()
                && (actual[actual_index].start + actual[actual_index].length) as u64 <= start
            {
                actual_index += 1;
            }
            if start < end
                && !actual.get(actual_index).is_some_and(|range| {
                    range.start as u64 <= start && (range.start + range.length) as u64 >= end
                })
            {
                return Err(invalid("Sparse allocation verification failed"));
            }
        }
        if file.metadata()?.len() != length {
            return Err(invalid("Sparse target length changed"));
        }
        Ok(())
    }
}
