<#
  Set Grove up on this PC. Safe to run again: it keeps your accounts, team and projects.

    powershell -ExecutionPolicy Bypass -File install.ps1
    powershell -ExecutionPolicy Bypass -File install.ps1 -Codex 2 -Claude 1
    powershell -ExecutionPolicy Bypass -File install.ps1 -Team C:\path\my-grove-team.json

  It installs one thing by itself: Pillow, for the sprites. Anything else that is missing is listed with how to get it.
#>
param([int]$Codex = 1, [int]$Claude = 1, [string]$Team)
Set-Location -LiteralPath $PSScriptRoot

# A real Python, not the Microsoft Store placeholder.
$python = $null
foreach ($try in @(@('py', '-3'), @('python'), @('python3'))) {
    if (-not (Get-Command $try[0] -ErrorAction SilentlyContinue)) { continue }
    $rest = @($try | Select-Object -Skip 1)
    $found = & $try[0] @rest -c 'import sys; print(sys.executable if sys.version_info >= (3, 11) else str())' 2>$null
    if ($LASTEXITCODE -eq 0 -and $found) { $python = "$found".Trim(); break }
}
if (-not $python) {
    Write-Host 'Grove needs Python 3.11 or newer. Install it, open a new window and run this again:' -ForegroundColor Yellow
    Write-Host '  winget install Python.Python.3.13'
    exit 1
}
Write-Host "Python: $python"

if (-not (Test-Path "$env:LOCALAPPDATA\Programs\herdr-app\herdr-app.exe") -and -not (Get-Command herdr-app -ErrorAction SilentlyContinue)) {
    Write-Host 'Grove runs inside Herdr. Install it from https://herdr.dev, open it once, then run this again.' -ForegroundColor Yellow
    exit 1
}

& $python -c 'import PIL' 2>$null
if ($LASTEXITCODE -ne 0) {
    & $python -m pip install --user pillow
    if ($LASTEXITCODE -ne 0) { Write-Host 'Pillow did not install. See the message above.' -ForegroundColor Yellow; exit 1 }
}

Write-Host 'Setting up. The first run downloads the sprites, about two minutes.'
& $python -u router.py setup --codex $Codex --claude $Claude
if ($LASTEXITCODE -ne 0) { Write-Host 'Setup stopped. See the message above.' -ForegroundColor Yellow; exit 1 }
if ($Team) {
    & $python router.py team import $Team
    if ($LASTEXITCODE -ne 0) { Write-Host 'Grove is installed, but that team file could not be added. See the message above.' -ForegroundColor Yellow; exit 1 }
}

Write-Host ''
& $python router.py doctor
Write-Host "`nNext: open Herdr, press Ctrl+Shift+L until you see Grove, then press Connect on each account."
exit 0
