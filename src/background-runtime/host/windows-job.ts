// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * The supervisor owns a kill-on-close Job. The target joins while suspended,
 * so even a short-lived command cannot leave an untracked child behind.
 * The supervisor inherits only the managed invocation's environment and pipes.
 */
const supervisor = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
  $launch = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:AIO_MANAGED_PROCESS)) | ConvertFrom-Json
  [Environment]::SetEnvironmentVariable('AIO_MANAGED_PROCESS', $null, 'Process')
  $compiler = [CodeDom.Compiler.CompilerParameters]::new()
  $compiler.GenerateInMemory = $true
  [void]$compiler.ReferencedAssemblies.Add("System.dll")
  $compiler.TempFiles = [CodeDom.Compiler.TempFileCollection]::new([IO.Path]::GetTempPath(), $false)
  Add-Type -CompilerParameters $compiler -TypeDefinition @"
using System;
using System.Text;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class AioManagedProcess {
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public long ProcessTime, JobTime;
    public uint Flags;
    public UIntPtr MinWorkingSet, MaxWorkingSet;
    public uint ActiveProcesses;
    public UIntPtr Affinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters {
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
  }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
    public Limits Basic;
    public IoCounters Io;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct StartupInfo {
    public uint Size;
    public string Reserved, Desktop, Title;
    public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
    public ushort ShowWindow, ReservedSize;
    public IntPtr ReservedData, Input, Output, Error;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo {
    public IntPtr Process, Thread;
    public uint ProcessId, ThreadId;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, uint size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, StringBuilder command, IntPtr processAttributes,
    IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string cwd,
    ref StartupInfo startup, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint timeout);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static void Check(bool success, string operation = "Windows process") {
    if (!success) {
      int code = Marshal.GetLastWin32Error();
      throw new Win32Exception(code, operation + ": " + new Win32Exception(code).Message);
    }
  }
  static string Quote(string value) {
    var result = new StringBuilder("\"");
    int slashes = 0;
    foreach (char c in value) {
      if (c == '\\') { slashes++; continue; }
      if (c == '"') result.Append('\\', slashes * 2 + 1).Append(c);
      else result.Append('\\', slashes).Append(c);
      slashes = 0;
    }
    return result.Append('\\', slashes * 2).Append('"').ToString();
  }
  public static int Run(string executable, string[] args, int parentId, string readyMarker) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    Check(job != IntPtr.Zero, "CreateJobObject");
    IntPtr parent = IntPtr.Zero;
    ProcessInfo process = new ProcessInfo();
    bool finished = false;
    try {
      parent = OpenProcess(0x00100000, false, parentId); Check(parent != IntPtr.Zero, "OpenProcess owner");
      var limits = new ExtendedLimits(); limits.Basic.Flags = 0x2000;
      Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))), "SetInformationJobObject");
      var startup = new StartupInfo();
      startup.Size = (uint)Marshal.SizeOf(typeof(StartupInfo)); startup.Flags = 0x100;
      startup.Input = GetStdHandle(-10); startup.Output = GetStdHandle(-11); startup.Error = GetStdHandle(-12);
      var command = new StringBuilder(Quote(executable));
      foreach (string arg in args) command.Append(' ').Append(Quote(arg));
      Check(CreateProcessW(executable, command, IntPtr.Zero, IntPtr.Zero, true,
        0x08000004, IntPtr.Zero, null, ref startup, out process), "CreateProcess");
      Check(AssignProcessToJobObject(job, process.Process), "AssignProcessToJobObject");
      Check(ResumeThread(process.Thread) != uint.MaxValue, "ResumeThread");
      if (!String.IsNullOrEmpty(readyMarker)) Console.Error.WriteLine(readyMarker);
      uint wait = WaitForMultipleObjects(2, new IntPtr[] { process.Process, parent }, false, uint.MaxValue);
      if (wait == 1) throw new Exception("The process owner has stopped");
      Check(wait == 0, "WaitForMultipleObjects");
      uint code; Check(GetExitCodeProcess(process.Process, out code));
      finished = true;
      return unchecked((int)code);
    } finally {
      if (!finished && process.Process != IntPtr.Zero) TerminateProcess(process.Process, 1);
      CloseHandle(job);
      if (parent != IntPtr.Zero) CloseHandle(parent);
      if (process.Thread != IntPtr.Zero) CloseHandle(process.Thread);
      if (process.Process != IntPtr.Zero) CloseHandle(process.Process);
    }
  }
}
"@
  $compiler.TempFiles.Delete()
  exit ([AioManagedProcess]::Run([string]$launch.executable, [string[]]$launch.args, [int]$launch.parentId, [string]$launch.readyMarker))
} catch {
  if ($null -ne $compiler) { $compiler.TempFiles.Delete() }
  [Console]::Error.WriteLine([string]$launch.failureMarker + $_.Exception.Message)
  exit 125
}
`;

export function windowsJobCommand(
  executable: string,
  args: string[],
  readyMarker?: string
) {
  const failureMarker = "AIO_PROCESS_FAILURE_" + randomUUID() + ":";
  const encoded = Buffer.from(
    JSON.stringify({
      executable,
      args,
      parentId: process.pid,
      failureMarker,
      readyMarker,
    }),
    "utf8"
  ).toString("base64");
  if (encoded.length > 24000)
    throw new Error("程序参数过长，请改用工作目录中的脚本文件");
  return {
    executable: path.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32/WindowsPowerShell/v1.0/powershell.exe"
    ),
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(supervisor, "utf16le").toString("base64"),
    ],
    env: { AIO_MANAGED_PROCESS: encoded },
    failureMarker,
  };
}
