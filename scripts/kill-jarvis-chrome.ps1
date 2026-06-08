# Close only Chrome using the JARVIS RPA profile (frees profile lock).
param([string]$ProfileDir = "")

if (-not $ProfileDir) {
  $ProfileDir = Join-Path (Join-Path $PSScriptRoot "..") ".jarvis-rpa-chrome-profile"
}
$needle = (Resolve-Path $ProfileDir -ErrorAction SilentlyContinue).Path
if (-not $needle) { $needle = $ProfileDir }
$needle = $needle.ToLower()

$killed = 0
Get-CimInstance Win32_Process -Filter "name='chrome.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($needle) } |
  ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    $killed++
    $_.ProcessId
  }
Write-Output "killed=$killed"
