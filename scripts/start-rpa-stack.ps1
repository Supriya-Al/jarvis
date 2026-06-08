# Start JARVIS RPA: Chrome (port 9222) + queue poller. Run from JARVIS folder.

$Root = Split-Path $PSScriptRoot -Parent

Set-Location $Root

. (Join-Path $PSScriptRoot 'jarvis-node.ps1')

$Node = Get-JarvisNodePath

$NodeVer = & $Node -v



Write-Host "=== JARVIS RPA Stack ===" -ForegroundColor Cyan

Write-Host "Node: $NodeVer ($Node)" -ForegroundColor DarkGray



# 1) Dependencies

if (-not (Test-Path "node_modules\playwright")) {

  Write-Host "Installing Playwright..." -ForegroundColor Yellow

  & $Node (Join-Path $env:ProgramFiles "nodejs\node_modules\npm\bin\npm-cli.js") install

  & $Node node_modules\playwright\cli.js install chromium

}



# Verify SQLite native module loads

& $Node -e "require('better-sqlite3'); require('./lib/conversation-engine').ensureConversationDb()" 2>$null

if ($LASTEXITCODE -ne 0) {

  Write-Host "Repairing better-sqlite3 for $NodeVer ..." -ForegroundColor Yellow

  Push-Location (Join-Path $Root "node_modules\better-sqlite3")

  & $Node "..\..\node_modules\prebuild-install\bin.js"

  Pop-Location

}



# 2) Chrome for automation

Write-Host "Starting Chrome (debug port 9222)..." -ForegroundColor Yellow

& $Node -e "require('./lib/ensure-chrome-cdp').ensureChromeCdp({log:(...a)=>console.log(...a)}).then(ok=>process.exit(ok?0:1))"



function Start-JarvisWorker($script, $label) {

  $running = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |

    Where-Object { $_.CommandLine -like "*$script*" }

  foreach ($p in $running) {

    Write-Host "Stopping old $label (PID $($p.ProcessId))..." -ForegroundColor Yellow

    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue

  }

  if ($running) { Start-Sleep -Milliseconds 800 }

  Write-Host "Starting $label..." -ForegroundColor Yellow

  Start-Process -FilePath $Node -ArgumentList "scripts\$script" -WorkingDirectory $Root -WindowStyle Normal

}



Start-JarvisWorker "rpa-queue-poller.js" "Queue poller"

Start-JarvisWorker "conversation-watcher.js" "Conversation watcher"



Write-Host ""

Write-Host "Ready:" -ForegroundColor Green

Write-Host "  Queue dashboard: http://localhost:3000/queue"

Write-Host "  Server:          npm start  (if not already running)"

Write-Host "  Search:          Open alibaba search water bottle"

Write-Host "  Supplier chat:   Open alibaba chat with suppliers about water bottle"

Write-Host "  Supplier replies: auto-queued on /queue when suppliers respond"

