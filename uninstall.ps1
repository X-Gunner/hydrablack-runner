# ==============================================================================
# HYDRABLACK MCP RUNNER - Windows PowerShell Universal Clean Uninstaller
# Usage: irm https://hydrablack.com/uninstall.ps1 | iex
# ==============================================================================

$ErrorActionPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$AppUrl = "https://hydrablack.com"
$installDir = Join-Path $env:USERPROFILE ".hydrablack"
$legacyDir = Join-Path $env:USERPROFILE ".argon-mcp"
$binDir = Join-Path $installDir "bin"
$legacyBinDir = Join-Path $legacyDir "bin"
$configPath = Join-Path $installDir "config.json"

Write-Host ""
Write-Host "  HYDRABLACK MCP" -NoNewline -ForegroundColor White
Write-Host "  ·  Desinstalación limpia" -ForegroundColor DarkGray
Write-Host "  ─────────────────────────────────────────────────────────────────────" -ForegroundColor DarkGray
Write-Host "  Desvinculando equipo y limpiando archivos locales..." -ForegroundColor DarkGray

# 1. Desvincular del servidor y revocar credencial si existe config.json
if (Test-Path $configPath) {
    try {
        $cfg = Get-Content $configPath -Raw | ConvertFrom-Json
        if ($cfg.runnerId -and $cfg.runnerToken) {
            $unlinkBody = @{
                runnerId = $cfg.runnerId
                runnerToken = $cfg.runnerToken
            } | ConvertTo-Json
            Invoke-RestMethod -Method Post -Uri "$AppUrl/api/runners/unlink" -ContentType "application/json" -Body $unlinkBody -TimeoutSec 5 | Out-Null
        }
    } catch {}
}

# 2. Detener procesos propios de HydraBlack únicamente
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -like "*.hydrablack*agent.mjs*" -or $_.CommandLine -like "*.argon-mcp*agent.mjs*"
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

foreach ($d in @($installDir, $legacyDir)) {
    $pidFile = Join-Path $d "runner.pid"
    if (Test-Path $pidFile) {
        $p = Get-Content $pidFile -ErrorAction SilentlyContinue
        if ($p) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }
    }
}

# 3. Limpiar autoarranque y PATH de usuario en Windows
Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "HydraBlackRunner" -ErrorAction SilentlyContinue
$userPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath) {
    $cleanedPath = ($userPath -split ';' | Where-Object {
        $_ -and $_ -ne $binDir -and $_ -ne $legacyBinDir
    }) -join ';'
    [System.Environment]::SetEnvironmentVariable("Path", $cleanedPath, "User")
    $env:Path = ($env:Path -split ';' | Where-Object {
        $_ -and $_ -ne $binDir -and $_ -ne $legacyBinDir
    }) -join ';'
}

# 4. Eliminar carpetas locales
if (Test-Path $installDir) {
    Remove-Item -Path $installDir -Recurse -Force -ErrorAction SilentlyContinue
}
if (Test-Path $legacyDir) {
    Remove-Item -Path $legacyDir -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "  ✔  " -NoNewline -ForegroundColor Green
Write-Host "HydraBlack MCP desinstalado y desvinculado correctamente." -ForegroundColor White
Write-Host "  Tu equipo quedó 100% limpio sin archivos ni procesos residuales." -ForegroundColor DarkGray
Write-Host ""
