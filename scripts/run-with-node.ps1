param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$Script,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$Rest
)

$Root = Split-Path $PSScriptRoot -Parent
Set-Location $Root
. (Join-Path $PSScriptRoot 'jarvis-node.ps1')
$Node = Get-JarvisNodePath
$target = Join-Path $Root $Script
if (-not (Test-Path $target)) { throw "Script not found: $target" }
& $Node $target @Rest
