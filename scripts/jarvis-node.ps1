# Resolve Node.js 22 for JARVIS (better-sqlite3 has no Node 24 prebuild on Windows).
$ErrorActionPreference = 'SilentlyContinue'

function Get-JarvisNodePath {
  $candidates = @(
    "$env:LOCALAPPDATA\Programs\cursor\resources\app\resources\helpers\node.exe",
    "$env:ProgramFiles\nodejs\node.exe",
    (Get-Command node -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
  ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique

  foreach ($exe in $candidates) {
    try {
      $ver = & $exe -v 2>$null
      if ($ver -match '^v22\.') { return $exe }
    } catch {}
  }

  foreach ($exe in $candidates) {
    try {
      $test = & $exe -e "require('better-sqlite3')" 2>$null
      if ($LASTEXITCODE -eq 0) { return $exe }
    } catch {}
  }

  if ($candidates.Count -gt 0) { return $candidates[0] }
  throw 'No compatible Node.js found. Install Node 22 LTS or run: npm rebuild better-sqlite3'
}

if ($MyInvocation.InvocationName -ne '.') {
  Get-JarvisNodePath
}
