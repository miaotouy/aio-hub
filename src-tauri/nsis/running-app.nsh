; Included through bundle.windows.nsis.installerHooks. Both the installer and
; uninstaller use the same check before changing files in the installation.
!macro AIOHUB_PROCESS_FUNCTIONS PREFIX
!if "${PREFIX}" == ""
  LangString AioCloseApp ${LANG_SIMPCHINESE} "AIO Hub 正在运行。请先保存工作，点击「确定」退出应用并继续。"
  LangString AioCloseLegacy ${LANG_SIMPCHINESE} "AIO Hub 正在运行。点击「确定」将强制结束旧版应用，未保存的内容可能丢失。也可以从托盘退出后再点「确定」。"
  LangString AioWaitApp ${LANG_SIMPCHINESE} "正在等待 AIO Hub 和后台服务退出…"
  LangString AioBusyApp ${LANG_SIMPCHINESE} "请从托盘退出 AIO Hub，等待后台任务结束，并关闭占用以下文件的程序后点击「重试」。$\r$\n$\r$\n$R8"
  LangString AioCloseApp ${LANG_ENGLISH} "AIO Hub is running. Save your work, then click OK to quit the app and continue."
  LangString AioCloseLegacy ${LANG_ENGLISH} "AIO Hub is running. Clicking OK will force the older app to close. Unsaved changes may be lost. You can also quit from the system tray before clicking OK."
  LangString AioWaitApp ${LANG_ENGLISH} "Waiting for AIO Hub and its background services to exit..."
  LangString AioBusyApp ${LANG_ENGLISH} "Quit AIO Hub from the system tray, wait for background tasks to finish and close any program using this file. Then click Retry.$\r$\n$\r$\n$R8"
!endif

; Read TokenUser with TOKEN_QUERY. Keep both buffers alive through EqualSid.
; $0 is the process handle, $1 points at a TOKEN_USER with room for its SID.
Function ${PREFIX}ReadProcessOwner
  System::Call 'advapi32::OpenProcessToken(p r0, i 8, *p .r2) i.r3'
  ${If} $3 <> 0
    System::Call 'advapi32::GetTokenInformation(p r2, i 1, p r1, i 256, *i .r4) i.r3'
    System::Call 'kernel32::CloseHandle(p r2)'
  ${EndIf}
FunctionEnd

; Find one instance of $R9 at $R8. Return an open handle in $R0 and PID in
; $R1, or zero if absent. The caller retains the handle while requesting exit.
Function ${PREFIX}FindInstalledProcess
  StrCpy $R0 0
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.r0'
  ${If} $0 = -1
    SetErrors
    Return
  ${EndIf}
  ; PROCESSENTRY32W layout depends on the NSIS stub, not the bundled app.
  !if ${NSIS_PTR_SIZE} == 8
    System::Alloc 568
    Pop $1
    System::Call '*$1(i 568)'
    IntPtrOp $2 $1 + 44
  !else
    System::Alloc 556
    Pop $1
    System::Call '*$1(i 556)'
    IntPtrOp $2 $1 + 36
  !endif
  System::Call 'kernel32::Process32FirstW(p r0, p r1) i.r3'
  ClearErrors
  ${If} $3 = 0
    SetErrors
  ${EndIf}
  ${While} $3 <> 0
    System::Call '*$2(&w260 .r4)'
    ${If} $4 == $R9
      System::Call '*$1(i, i, i .R1)'
      ; PROCESS_QUERY_LIMITED_INFORMATION works even when the full query is denied.
      System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i R1) p.R0'
      ${If} $R0 <> 0
        System::Call 'kernel32::QueryFullProcessImageNameW(p R0, i 0, w .r4, *i ${NSIS_MAX_STRLEN}) i.r5'
        ${If} $5 <> 0
        ${AndIf} $4 == $R8
          ${Break}
        ${EndIf}
        System::Call 'kernel32::CloseHandle(p R0)'
        StrCpy $R0 0
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::Process32NextW(p r0, p r1) i.r3'
  ${EndWhile}
  System::Free $1
  System::Call 'kernel32::CloseHandle(p r0)'
FunctionEnd

Function ${PREFIX}CloseInstalledApp
  retry:
    StrCpy $R9 "${MAINBINARYNAME}.exe"
    GetFullPathName $R8 "$INSTDIR\$R9"
  scan:
    Call ${PREFIX}FindInstalledProcess
    IfErrors busy
    ${If} $R0 = 0
      ; A protected process can deny even a limited query. Check for sharing
      ; violations before replacing any files. OPEN_EXISTING never truncates.
      System::Call 'kernel32::CreateFileW(w R8, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r0 ?e'
      Pop $1
      ${If} $0 = -1
        StrCmp $1 32 busy
      ${Else}
        System::Call 'kernel32::CloseHandle(p r0)'
      ${EndIf}
      ${If} $R9 == "bun.exe"
        Return
      ${EndIf}
      StrCpy $R9 "bun.exe"
      GetFullPathName $R8 "$INSTDIR\background-runtime\$R9"
      Goto scan
    ${EndIf}

    ; Bun drains pending work on shutdown or EOF. Never terminate a worker.
    ${If} $R9 == "bun.exe"
      Goto wait_for_exit
    ${EndIf}
    System::Alloc 256
    Pop $5
    System::Alloc 256
    Pop $6
    StrCpy $0 -1
    StrCpy $1 $5
    Call ${PREFIX}ReadProcessOwner
    ${If} $3 <> 0
      StrCpy $0 $R0
      StrCpy $1 $6
      Call ${PREFIX}ReadProcessOwner
      ${If} $3 <> 0
        System::Call '*$5(p .r0)'
        System::Call '*$6(p .r1)'
        System::Call 'advapi32::EqualSid(p r0, p r1) i.r3'
      ${EndIf}
    ${EndIf}
    System::Free $5
    System::Free $6
    StrCmp $3 0 blocked

    System::Call 'kernel32::OpenEventW(i 2, i 0, w "Local\AioHub.Exit.$R1") p.R2 ?e'
    Pop $4
    ${If} $R2 <> 0
      IfSilent signal
      StrCmp $PassiveMode 1 signal
      MessageBox MB_OKCANCEL|MB_ICONINFORMATION "$(AioCloseApp)" IDCANCEL cancel
      signal:
      System::Call 'kernel32::SetEvent(p R2) i.r3'
      System::Call 'kernel32::CloseHandle(p R2)'
      StrCmp $3 0 blocked
    ${Else}
      ; Older versions lack the event. Only force-close after explicit consent.
      ; Updater launches are already exiting and only need time to finish.
      StrCmp $4 2 0 blocked
      IfSilent wait_for_exit
      StrCmp $PassiveMode 1 wait_for_exit
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(AioCloseLegacy)" IDCANCEL cancel
      ; A user can quit manually while the prompt is open. Check the original
      ; process after opening the second handle to avoid acting on a reused PID.
      System::Call 'kernel32::OpenProcess(i 1, i 0, i R1) p.r5'
      System::Call 'kernel32::GetExitCodeProcess(p R0, *i .r4) i.r3'
      ${If} $5 <> 0
        ${If} $3 <> 0
        ${AndIf} $4 = 259
          System::Call 'kernel32::TerminateProcess(p r5, i 1) i.r3'
        ${EndIf}
        System::Call 'kernel32::CloseHandle(p r5)'
      ${ElseIf} $4 = 259
        Goto blocked
      ${EndIf}
      StrCmp $3 0 blocked
    ${EndIf}

  wait_for_exit:
    DetailPrint "$(AioWaitApp)"
    StrCpy $5 150
    ${Do}
      System::Call 'kernel32::GetExitCodeProcess(p R0, *i .r4) i.r3'
      StrCmp $3 0 blocked
      ${If} $4 <> 259
        System::Call 'kernel32::CloseHandle(p R0)'
        Goto scan
      ${EndIf}
      Sleep 100
      IntOp $5 $5 - 1
    ${LoopUntil} $5 = 0
  blocked:
    System::Call 'kernel32::CloseHandle(p R0)'
  busy:
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(AioBusyApp)" /SD IDCANCEL IDRETRY retry
    Goto stop
  cancel:
    ${If} $R2 <> 0
      System::Call 'kernel32::CloseHandle(p R2)'
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p R0)'
  stop:
    SetErrorLevel 1
    Quit
FunctionEnd
!macroend
