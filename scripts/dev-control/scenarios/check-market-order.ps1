# Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
param(
  [Parameter(Mandatory)][int]$Port,
  [Parameter(Mandatory)][ValidatePattern('^cp_\d{8}_[a-zA-Z0-9]{6}$')][string]$CanvasId,
  [Parameter(Mandatory)][ValidateSet(1, 2)][int]$Round
)
$ErrorActionPreference = 'Stop'
$listener = @(Get-NetTCPConnection -State Listen -LocalPort $Port)
$exe = (Resolve-Path "$PSScriptRoot/../../../src-tauri/target/debug/aiohub.exe").Path
if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or
    (Get-Process -Id $listener[0].OwningProcess).Path -ne $exe) { throw '请选择本仓库 Tauri debug 进程的回环 WebDriver 端口。' }
$base = "http://127.0.0.1:$Port"
function Post($route, $body) {
  $json = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 8 -Compress))
  (Invoke-RestMethod -Uri "$base$route" -Method Post -Body $json -ContentType 'application/json; charset=utf-8' -TimeoutSec 12).value
}
$sid = (Post '/session' @{ capabilities = @{ alwaysMatch = @{ browserName = 'tauri' } } }).sessionId
try {
  $api = "/session/$sid"
  Post "$api/window" @{ handle = "canvas-win-$CanvasId" } | Out-Null
  function EvalSync($js) { Post "$api/execute/sync" @{ script = $js; args = @() } }
  if ((EvalSync 'return location.pathname') -cne "/canvas-window/$CanvasId") { throw '画布窗口尚未就绪。' }
  $probe = Get-Content -Raw -Encoding utf8 "$PSScriptRoot/market-order-preview.js"
  $key = 'marketOrder_' + [Guid]::NewGuid().ToString('N')
  if (!(EvalSync "$probe`nreturn startOrderCheck('$key', $Round)")) { throw '请先打开周末市集备货单预览。' }
  for ($i=0; $i -lt 36; $i++) {
    $result = EvalSync "return window['$key'] ?? null"
    if ($null -ne $result) {
      EvalSync "delete window['$key']; return true" | Out-Null
      if ($result.error) { throw $result.error }
      $result.states | ConvertTo-Json -Depth 6
      return
    }
    Start-Sleep -Milliseconds 200
  }
  throw '未收到试算结果，请核对窗口是否已关闭。'
} finally {
  Invoke-RestMethod -Method Delete -Uri "$base/session/$sid" -TimeoutSec 5 | Out-Null
}
