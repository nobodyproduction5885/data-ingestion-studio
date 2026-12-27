$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$Url = "http://127.0.0.1:8765/"

Write-Host ""
Write-Host "LLM Data Infusion Studio - zero-install build"
Write-Host "Opening $Url"
Write-Host "Keep this window open while using the app. Press Ctrl+C to stop."
Write-Host ""

$Python = Get-Command py -ErrorAction SilentlyContinue
if ($null -eq $Python) {
    $Python = Get-Command python -ErrorAction SilentlyContinue
}
if ($null -eq $Python) {
    throw "Python was not found on PATH. Open standalone\index.html directly, or install Python."
}

& $Python.Source scripts/run_standalone.py
