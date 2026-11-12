# Copyright 2026 miaotouy(Github@miaotouy)
# SPDX-License-Identifier: Apache-2.0
# Prepare independent Windows metadata fixtures in a new directory.
param([Parameter(Mandatory = $true)][string]$Root)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$Root = [IO.Path]::GetFullPath($Root)
if (Test-Path -LiteralPath $Root) { throw 'Choose a new fixture directory' }

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class ForeignOwnerFixture {
    [StructLayout(LayoutKind.Sequential)]
    struct Luid { public uint Low; public int High; }
    [StructLayout(LayoutKind.Sequential)]
    struct Privileges { public uint Count; public Luid Luid; public uint Attributes; }
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr data);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenThreadToken(IntPtr thread, uint access, bool asSelf, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attributes, int level, int kind, out IntPtr duplicate);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool LookupPrivilegeValue(string system, string name, out Luid luid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AdjustTokenPrivileges(IntPtr token, bool disable, ref Privileges state, uint length, IntPtr previous, IntPtr needed);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetThreadToken(IntPtr thread, IntPtr token);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertStringSidToSid(string text, out IntPtr sid);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    static extern uint SetNamedSecurityInfo(string path, int kind, uint information, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);

    static void Check(bool ok) { if (!ok) throw new Win32Exception(); }
    public static void Set(string path) {
        IntPtr original;
        bool hadThread = OpenThreadToken(GetCurrentThread(), 0x0e, true, out original);
        if (!hadThread) {
            int error = Marshal.GetLastWin32Error();
            if (error != 1008) throw new Win32Exception(error);
            Check(OpenProcessToken(GetCurrentProcess(), 0x0a, out original));
        }
        IntPtr temporary = IntPtr.Zero, owner = IntPtr.Zero;
        bool active = false;
        try {
            Check(DuplicateTokenEx(original, 0x2c, IntPtr.Zero, 2, 2, out temporary));
            Luid id;
            Check(LookupPrivilegeValue(null, "SeRestorePrivilege", out id));
            var state = new Privileges { Count = 1, Luid = id, Attributes = 2 };
            Check(AdjustTokenPrivileges(temporary, false, ref state, 0, IntPtr.Zero, IntPtr.Zero));
            int error = Marshal.GetLastWin32Error();
            if (error != 0) throw new Win32Exception(error);
            Check(SetThreadToken(IntPtr.Zero, temporary));
            active = true;
            Check(ConvertStringSidToSid("S-1-5-21-12345-23456-34567-4242", out owner));
            uint result = SetNamedSecurityInfo(path, 1, 1, owner, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (result != 0) throw new Win32Exception((int)result);
        } finally {
            if (active && !SetThreadToken(IntPtr.Zero, hadThread ? original : IntPtr.Zero))
                Environment.FailFast("Thread identity restoration failed");
            if (owner != IntPtr.Zero) LocalFree(owner);
            if (temporary != IntPtr.Zero) CloseHandle(temporary);
            CloseHandle(original);
        }
    }
}
'@

New-Item -ItemType Directory -Path $Root | Out-Null
$folder = Join-Path $Root 'folder'
New-Item -ItemType Directory -Path $folder | Out-Null
foreach ($path in @((Join-Path $Root 'source'), (Join-Path $folder 'child'))) {
    [IO.File]::WriteAllText($path, 'foreign owner body', [Text.UTF8Encoding]::new($false))
    Set-Content -LiteralPath $path -Stream 'binary' -Encoding Byte -Value ([byte[]]@(0, 255, 42))
}
foreach ($path in @((Join-Path $Root 'source'), $folder, (Join-Path $folder 'child'))) {
    $directory = [IO.Directory]::Exists($path)
    $acl = if ($directory) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
    $acl.SetAccessRuleProtection($true, $false)
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $rule = if ($directory) {
        [Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit', [Security.AccessControl.PropagationFlags]::None, 'Allow')
    } else {
        [Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'Allow')
    }
    $acl.AddAccessRule($rule)
    if ($directory) { [IO.Directory]::SetAccessControl($path, $acl) } else { [IO.File]::SetAccessControl($path, $acl) }
    [ForeignOwnerFixture]::Set($path)
}
Write-Output $Root
