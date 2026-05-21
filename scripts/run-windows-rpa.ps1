# JARVIS Windows RPA (Playwright) — run from repo root
# Example:
#   .\scripts\run-windows-rpa.ps1 -Command "Alibaba workflow login search water bottles chat send quotation"

param(
    [string]$Command = "Alibaba workflow login search water bottle suppliers chat collect email send quotation",
    [switch]$Headed,
    [switch]$Pause,
    [switch]$Chrome
)

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $Root

if (-not (Test-Path "node_modules\playwright")) {
    Write-Host "Installing Playwright..."
    npm install playwright --no-save
    npx playwright install chromium
}

$args = @("scripts/windows-rpa-runner.js", $Command)
if ($Headed) { $args += "--headed" }
if ($Pause) { $args += "--pause" }
if ($Chrome) { $args += "--chrome" }

Write-Host "JARVIS Windows RPA starting..."
node @args
