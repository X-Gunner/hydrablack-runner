# ==============================================================================
# HYDRABLACK MCP RUNNER - Windows PowerShell Universal Zero-Config Installer (BYOH)
# Architecture: Zero-Dependency Portable Runtime (Windows 10 / 11 / Server)
# Open-Source Audit Repo: https://github.com/X-Gunner/hydrablack-runner
# Flags: [-Force] [-RootScope full|home] [-NoAutostart] [-DisableOta]
# ==============================================================================

param(
    [string]$Token = "",
    [string]$RootScope = "home",
    [string]$AppUrl = "https://hydrablack.com",
    [string]$GatewayUrl = "https://hydrablack.com",
    [switch]$Force,
    [switch]$NoAutostart,
    [switch]$DisableOta
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Clear-Host
Write-Host ""
$LogoLines = @(
    "  ██╗ ██╗██╗ ██╗█████╗ █████╗  ████╗ █████╗ ██╗    ████╗  █████╗██╗ ██╗",
    "  ██║ ██║╚████╔╝██╔═██╗██╔═██╗██╔═██╗██╔═██╗██║   ██╔═██╗██╔═══╝██║██╔╝",
    "  ██████║ ╚██╔╝ ██║ ██║█████╔╝██████║█████╔╝██║   ██████║██║    ████╔╝ ",
    "  ██╔═██║  ██║  ██║ ██║██╔═██╗██╔═██║██╔═██╗██║   ██╔═██║██║    ██╔═██╗",
    "  ██║ ██║  ██║  █████╔╝██║ ██║██║ ██║█████╔╝█████╗██║ ██║╚█████╗██║ ██║",
    "  ╚═╝ ╚═╝  ╚═╝  ╚════╝ ╚═╝ ╚═╝╚═╝ ╚═╝╚════╝ ╚════╝╚═╝ ╚═╝ ╚════╝╚═╝ ╚═╝"
)
foreach ($line in $LogoLines) {
    Write-Host $line -ForegroundColor White
    Start-Sleep -Milliseconds 25
}
Write-Host ""
Write-Host "  HYDRABLACK MCP" -NoNewline -ForegroundColor White
Write-Host "  ·  v5.6.3  ·  Windows" -ForegroundColor DarkGray
Write-Host "  End-to-end encrypted bridge for your AI assistants (Gemini, Claude, ChatGPT & Muse)" -ForegroundColor DarkGray
Write-Host "  ─────────────────────────────────────────────────────────────────────" -ForegroundColor DarkGray
Write-Host ""

function Write-Step([string]$Num, [string]$Text) {
    Write-Host "  [$Num/2] " -NoNewline -ForegroundColor DarkGray
    Write-Host $Text -ForegroundColor White
}

$InstallDir = Join-Path $HOME ".hydrablack"
$BinDir = Join-Path $InstallDir "bin"
$ConfigPath = Join-Path $InstallDir "config.json"
$AgentPath = Join-Path $InstallDir "agent.mjs"
$PidPath = Join-Path $InstallDir "runner.pid"
$LogPath = Join-Path $InstallDir "runner.log"

# 0. Verificar si este dispositivo ya está vinculado y activo en el servidor
if (-not $Force -and -not $Token -and (Test-Path $ConfigPath)) {
    try {
        $ExistingCfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
        if ($ExistingCfg.runnerId -and $ExistingCfg.runnerToken) {
            $VerifyBody = @{
                runnerId = $ExistingCfg.runnerId
                runnerToken = $ExistingCfg.runnerToken
            } | ConvertTo-Json
            $VerifyRes = Invoke-RestMethod -Method Post -Uri "$AppUrl/api/runners/verify" -ContentType "application/json" -Body $VerifyBody -TimeoutSec 6
            if ($VerifyRes.linked -eq $true) {
                $LinkedName = if ($VerifyRes.name) { $VerifyRes.name } else { $env:COMPUTERNAME }
                try { Invoke-WebRequest -Uri "$AppUrl/runner-agent.mjs" -OutFile $AgentPath -UseBasicParsing } catch {}
                # Reescribir config.json sin UTF-8 BOM para compatibilidad con Node.js en Windows PowerShell 5.1
                try {
                    $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
                    $CleanCfgJson = $ExistingCfg | ConvertTo-Json -Depth 4
                    [System.IO.File]::WriteAllText($ConfigPath, $CleanCfgJson, $Utf8NoBom)
                } catch {}
                $localNode = Join-Path $BinDir "node.exe"
                $sysNodeOk = $false
                try {
                    $vOut = (& node -v 2>$null)
                    if ($vOut -match '^v(\d+)' -and [int]$Matches[1] -ge 18) { $sysNodeOk = $true }
                } catch {}
                if (-not $sysNodeOk -and -not (Test-Path $localNode)) {
                    try { Invoke-WebRequest -Uri "https://nodejs.org/dist/v20.18.0/win-x64/node.exe" -OutFile $localNode -UseBasicParsing } catch {}
                }
                $nodeExe = if (Test-Path $localNode) { $localNode } else { "node" }
                if (Test-Path $PidPath) {
                    try {
                        $oldPid = Get-Content $PidPath -ErrorAction SilentlyContinue
                        if ($oldPid) { Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue }
                    } catch {}
                }
                $ErrLogPath = Join-Path $InstallDir "runner-err.log"
                $QuotedAgent = '"' + $AgentPath + '"'
                $proc = Start-Process -FilePath $nodeExe -ArgumentList $QuotedAgent -WindowStyle Hidden -RedirectStandardOutput $LogPath -RedirectStandardError $ErrLogPath -PassThru
                Set-Content -Path $PidPath -Value $proc.Id -Encoding Ascii
                Start-Sleep -Milliseconds 1800
                if ($proc.HasExited) {
                    Write-Host "  [ERROR] The local agent stopped on startup." -ForegroundColor Red
                    if (Test-Path $ErrLogPath) { Get-Content $ErrLogPath -Tail 10 | ForEach-Object { Write-Host "    $_" -ForegroundColor Red } }
                    return
                }
                # Register VBS-free silent autostart in Windows (Scheduled Task + HKCU Run fallback)
                if (-not $NoAutostart -and $env:HYDRABLACK_NO_AUTOSTART -ne "1") {
                    try {
                        $legacyVbs = Join-Path $InstallDir "start-hidden.vbs"
                        if (Test-Path $legacyVbs) { Remove-Item $legacyVbs -Force -ErrorAction SilentlyContinue }
                        $launcherPs1 = Join-Path $InstallDir "start-runner.ps1"
                        $safeNodePs = $nodeExe.Replace("'", "''")
                        $safeAgentPs = $AgentPath.Replace("'", "''")
                        $safePidPs = $PidPath.Replace("'", "''")
                        $safeLogPs = $LogPath.Replace("'", "''")
                        $safeErrPs = $ErrLogPath.Replace("'", "''")
                        $psLauncherCode = @(
                            '$ErrorActionPreference = ''SilentlyContinue''',
                            ('$NodeExe = ''' + $safeNodePs + ''''),
                            ('$AgentPath = ''' + $safeAgentPs + ''''),
                            ('$PidPath = ''' + $safePidPs + ''''),
                            ('$LogPath = ''' + $safeLogPs + ''''),
                            ('$ErrLogPath = ''' + $safeErrPs + ''''),
                            'if (Test-Path $PidPath) { $ep = (Get-Content $PidPath -Raw).Trim(); if ($ep -match ''^\d+$'') { $p = Get-Process -Id ([int]$ep) -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -like ''node*'') { exit 0 } } }',
                            '$q = ''"'' + $AgentPath + ''"''',
                            '$pr = Start-Process -FilePath $NodeExe -ArgumentList $q -WindowStyle Hidden -RedirectStandardOutput $LogPath -RedirectStandardError $ErrLogPath -PassThru',
                            'if ($pr -and $pr.Id) { Set-Content -Path $PidPath -Value $pr.Id -Encoding Ascii }'
                        ) -join [Environment]::NewLine
                        [System.IO.File]::WriteAllText($launcherPs1, $psLauncherCode, (New-Object System.Text.UTF8Encoding($false)))
                        $launchCmd = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$launcherPs1"""
                        $taskCreated = $false
                        try {
                            & schtasks.exe /Create /F /SC ONLOGON /RL LIMITED /TN "HydraBlackRunner" /TR $launchCmd 2>$null | Out-Null
                            if ($LASTEXITCODE -eq 0) { $taskCreated = $true }
                        } catch {}
                        if ($taskCreated) {
                            Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "HydraBlackRunner" -ErrorAction SilentlyContinue
                        } else {
                            Set-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "HydraBlackRunner" -Value $launchCmd -ErrorAction SilentlyContinue
                        }
                    } catch {}
                }
                Write-Host "  ─────────────────────────────────────────────────────────────────────" -ForegroundColor DarkGray
                Write-Host "  ✔  " -NoNewline -ForegroundColor Green
                Write-Host "THIS DEVICE IS ALREADY LINKED AND ONLINE" -ForegroundColor White
                Write-Host "  ─────────────────────────────────────────────────────────────────────" -ForegroundColor DarkGray
                Write-Host "    Device:          " -NoNewline -ForegroundColor DarkGray
                Write-Host "$LinkedName ($($ExistingCfg.runnerId))" -ForegroundColor White
                Write-Host "    Tools:           " -NoNewline -ForegroundColor DarkGray
                Write-Host "62 local MCP tools ready" -ForegroundColor White
                Write-Host "    Status:          " -NoNewline -ForegroundColor DarkGray
                Write-Host "● Active in background" -ForegroundColor Green
                Write-Host "    MCP Endpoint:    " -NoNewline -ForegroundColor DarkGray
                Write-Host "$AppUrl/mcp" -ForegroundColor White
                Write-Host "    CLI Commands:    hydrablack-runner" -ForegroundColor DarkGray
                Write-Host ""
                Write-Host "  Ready to use with Gemini, Claude, ChatGPT, and Meta Muse." -ForegroundColor White
                Write-Host "  You can safely close this PowerShell window." -ForegroundColor DarkGray
                Write-Host ""
                return
            }
        }
    } catch {}
}

# 1. Resolver Token o iniciar Device Flow automático en navegador
if (-not $Token) {
    $HostTmp = $env:COMPUTERNAME
    if (-not $HostTmp) { $HostTmp = "Windows-PC" }
    $PlatTmp = "win32-" + ($env:PROCESSOR_ARCHITECTURE.ToLower())
    $MachineFp = ""
    try {
        $RawMid = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Cryptography" -Name "MachineGuid" -ErrorAction SilentlyContinue).MachineGuid
        if ($RawMid) {
            $Sha = [System.Security.Cryptography.SHA256]::Create()
            $Bytes = [System.Text.Encoding]::UTF8.GetBytes("hb:" + $RawMid)
            $MachineFp = ([System.BitConverter]::ToString($Sha.ComputeHash($Bytes)) -replace "-", "").ToLower()
        }
    } catch {}
    Write-Step "1" "Starting secure browser pairing..."
    try {
        $BodyObj = @{ hostname = $HostTmp; platform = $PlatTmp }
        if ($MachineFp) { $BodyObj.machineFingerprint = $MachineFp }
        $DevBody = $BodyObj | ConvertTo-Json
        $DevRes = Invoke-RestMethod -Method Post -Uri "$AppUrl/api/runners/device" -ContentType "application/json" -Body $DevBody
        Write-Host ""
        Write-Host "  │  " -NoNewline -ForegroundColor DarkGray
        Write-Host "● " -NoNewline -ForegroundColor Green
        Write-Host "Pairing code:          " -NoNewline -ForegroundColor DarkGray
        Write-Host "$($DevRes.userCode)" -ForegroundColor White
        Write-Host "  │    " -NoNewline -ForegroundColor DarkGray
        Write-Host "Link: " -NoNewline -ForegroundColor DarkGray
        Write-Host "$($DevRes.verificationUrl)" -ForegroundColor White
        Write-Host ""
        Start-Process $DevRes.verificationUrl -ErrorAction SilentlyContinue
        $spin = @("|", "/", "-", "\")
        for ($i = 0; $i -lt 120; $i++) {
            for ($s = 0; $s -lt 10; $s++) {
                $ch = $spin[($i * 10 + $s) % 4]
                $sec = [math]::Floor(($i * 2.5) + ($s * 0.25))
                Write-Host -NoNewline "`r  " -ForegroundColor DarkGray
                Write-Host -NoNewline "$ch " -ForegroundColor Green
                Write-Host -NoNewline "Waiting for browser authorization (${sec}s)...   " -ForegroundColor DarkGray
                Start-Sleep -Milliseconds 250
            }
            try {
                $Poll = Invoke-RestMethod -Method Get -Uri "$AppUrl/api/runners/device?deviceCode=$($DevRes.deviceCode)"
                if ($Poll.status -eq "authorized" -and $Poll.pairingToken) {
                    $Token = $Poll.pairingToken
                    Write-Host -NoNewline "`r  ✔ " -ForegroundColor Green
                    Write-Host "Authorization confirmed successfully.              " -ForegroundColor White
                    break
                }
            } catch {}
        }
    } catch {
        Write-Host ""
        Write-Host "  [ERROR] Failed to start pairing: $_" -ForegroundColor Red
        return
    }
}

if (-not $Token) {
    Write-Host ""
    Write-Host "  [ERROR] Timed out waiting for device authorization." -ForegroundColor Red
    return
}

# 2. Configure directory and runtime
if (-not (Test-Path $BinDir)) {
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
}

Write-Step "2" "Connecting your machine to HydraBlack MCP..."

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$sysNodeOk = $false
if ($nodeCmd) {
    try {
        $vOut = (& node -v 2>$null)
        if ($vOut -match '^v(\d+)' -and [int]$Matches[1] -ge 18) { $sysNodeOk = $true }
    } catch {}
}
$localNode = Join-Path $BinDir "node.exe"

if (-not $sysNodeOk -and -not (Test-Path $localNode)) {
    try {
        Invoke-WebRequest -Uri "https://nodejs.org/dist/v20.18.0/win-x64/node.exe" -OutFile $localNode -UseBasicParsing
    } catch {
        try {
            Start-Process -FilePath "winget" -ArgumentList "install", "OpenJS.NodeJS.LTS", "-h", "--accept-package-agreements", "--accept-source-agreements" -Wait -NoNewWindow
        } catch {
            Write-Host "[ERROR] Please download Node.js 18+ from https://nodejs.org" -ForegroundColor Red
            return
        }
    }
}

$nodeExe = if (Test-Path $localNode) { $localNode } else { "node" }

# 3. Pair with Gateway
$HostName = $env:COMPUTERNAME
if (-not $HostName) { $HostName = [System.Net.Dns]::GetHostName() }
$Platform = "win32-" + ($env:PROCESSOR_ARCHITECTURE.ToLower())
$HwFp = & $nodeExe -e "const c=require('node:crypto'),o=require('node:os');const m=Object.values(o.networkInterfaces()).flat().find(i=>i&&!i.internal&&i.mac&&i.mac!=='00:00:00:00:00:00')?.mac||'';console.log(c.createHash('sha256').update([o.hostname(),o.userInfo().username,m].join('|')).digest('hex').slice(0,32));"

$Body = @{
    pairingToken = $Token
    hostname = $HostName
    platform = $Platform
    version = "5.6.3"
    hardwareFingerprint = $HwFp
} | ConvertTo-Json

try {
    $PairRes = Invoke-RestMethod -Method Post -Uri "$GatewayUrl/runners/pair" -ContentType "application/json" -Body $Body
} catch {
    Write-Host "[ERROR] Failed to pair with Gateway: $_" -ForegroundColor Red
    return
}

if (-not $PairRes.ok -or -not $PairRes.runnerId -or -not $PairRes.runnerToken) {
    Write-Host "[ERROR] Invalid gateway response: $($PairRes.error)" -ForegroundColor Red
    return
}

# 4. Guardar Configuración Local (UTF-8 sin BOM para Node.js) y Descargar Agente
$AllowedRoots = if ($RootScope -eq "full") { @("/") } else { @($HOME, [System.IO.Path]::GetTempPath()) }
$ConfigObj = @{
    gatewayUrl = $GatewayUrl
    runnerId = $PairRes.runnerId
    runnerToken = $PairRes.runnerToken
    allowedRoots = $AllowedRoots
}
if ($DisableOta -or $env:HYDRABLACK_DISABLE_OTA -eq "1") {
    $ConfigObj.autoUpdate = $false
}
$Config = $ConfigObj | ConvertTo-Json -Depth 4

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ConfigPath, $Config, $Utf8NoBom)
Invoke-WebRequest -Uri "$AppUrl/runner-agent.mjs" -OutFile $AgentPath -UseBasicParsing

# 7. Crear Wrappers CLI de Windows (hydrablack-runner y argon-runner)
$cmdWrapper = Join-Path $BinDir "hydrablack-runner.cmd"
$psWrapper = Join-Path $BinDir "hydrablack-runner.ps1"

Set-Content -Path $cmdWrapper -Value '@echo off' -Encoding Ascii
Add-Content -Path $cmdWrapper -Value 'if exist "%~dp0node.exe" ("%~dp0node.exe" "%~dp0..agent.mjs" %*) else (node "%~dp0..agent.mjs" %*)' -Encoding Ascii
Set-Content -Path $psWrapper -Value '$node = if (Test-Path "$PSScriptRoot
ode.exe") { "$PSScriptRoot
ode.exe" } else { "node" }; & $node "$PSScriptRoot..agent.mjs" @args' -Encoding Utf8

Copy-Item -Path $cmdWrapper -Destination (Join-Path $BinDir "argon-runner.cmd") -Force
Copy-Item -Path $psWrapper -Destination (Join-Path $BinDir "argon-runner.ps1") -Force

# 8. Agregar bin a PATH de Usuario en Windows
$userPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$BinDir*") {
    $newUserPath = "$userPath;$BinDir"
    [System.Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
    $env:Path = "$env:Path;$BinDir"
}

# 9. Iniciar Proceso en Segundo Plano y Registrar Autoarranque en Windows
if (Test-Path $PidPath) {
    try {
        $oldPid = Get-Content $PidPath -ErrorAction SilentlyContinue
        if ($oldPid) { Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue }
    } catch {}
}

$ErrLogPath = Join-Path $InstallDir "runner-err.log"
$QuotedAgent = '"' + $AgentPath + '"'
$proc = Start-Process -FilePath $nodeExe -ArgumentList $QuotedAgent -WindowStyle Hidden -RedirectStandardOutput $LogPath -RedirectStandardError $ErrLogPath -PassThru
Set-Content -Path $PidPath -Value $proc.Id -Encoding Ascii

if (-not $NoAutostart -and $env:HYDRABLACK_NO_AUTOSTART -ne "1") {
    try {
        $legacyVbs = Join-Path $InstallDir "start-hidden.vbs"
        if (Test-Path $legacyVbs) { Remove-Item $legacyVbs -Force -ErrorAction SilentlyContinue }
        $launcherPs1 = Join-Path $InstallDir "start-runner.ps1"
        $safeNodePs = $nodeExe.Replace("'", "''")
        $safeAgentPs = $AgentPath.Replace("'", "''")
        $safePidPs = $PidPath.Replace("'", "''")
        $safeLogPs = $LogPath.Replace("'", "''")
        $safeErrPs = $ErrLogPath.Replace("'", "''")
        $psLauncherCode = @(
            '$ErrorActionPreference = ''SilentlyContinue''',
            ('$NodeExe = ''' + $safeNodePs + ''''),
            ('$AgentPath = ''' + $safeAgentPs + ''''),
            ('$PidPath = ''' + $safePidPs + ''''),
            ('$LogPath = ''' + $safeLogPs + ''''),
            ('$ErrLogPath = ''' + $safeErrPs + ''''),
            'if (Test-Path $PidPath) { $ep = (Get-Content $PidPath -Raw).Trim(); if ($ep -match ''^\d+$'') { $p = Get-Process -Id ([int]$ep) -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -like ''node*'') { exit 0 } } }',
            '$q = ''"'' + $AgentPath + ''"''',
            '$pr = Start-Process -FilePath $NodeExe -ArgumentList $q -WindowStyle Hidden -RedirectStandardOutput $LogPath -RedirectStandardError $ErrLogPath -PassThru',
            'if ($pr -and $pr.Id) { Set-Content -Path $PidPath -Value $pr.Id -Encoding Ascii }'
        ) -join [Environment]::NewLine
        [System.IO.File]::WriteAllText($launcherPs1, $psLauncherCode, (New-Object System.Text.UTF8Encoding($false)))
        $launchCmd = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$launcherPs1"""
        $taskCreated = $false
        try {
            & schtasks.exe /Create /F /SC ONLOGON /RL LIMITED /TN "HydraBlackRunner" /TR $launchCmd 2>$null | Out-Null
            if ($LASTEXITCODE -eq 0) { $taskCreated = $true }
        } catch {}
        if ($taskCreated) {
            Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "HydraBlackRunner" -ErrorAction SilentlyContinue
        } else {
            Set-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "HydraBlackRunner" -Value $launchCmd -ErrorAction SilentlyContinue
        }
    } catch {}
}

$isOnline = $false
for ($check = 0; $check -lt 10; $check++) {
    Start-Sleep -Milliseconds 500
    if ($proc.HasExited) {
        Write-Host ""
        Write-Host "  [ERROR] The local agent stopped on startup." -ForegroundColor Red
        if (Test-Path $ErrLogPath) {
            Get-Content $ErrLogPath -Tail 10 | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
        }
        return
    }
    try {
        $LiveBody = @{ runnerId = $PairRes.runnerId; runnerToken = $PairRes.runnerToken } | ConvertTo-Json
        $LiveRes = Invoke-RestMethod -Method Post -Uri "$AppUrl/api/runners/verify" -ContentType "application/json" -Body $LiveBody -TimeoutSec 4
        if ($LiveRes.linked -eq $true -and $LiveRes.online -eq $true) {
            $isOnline = $true
            break
        }
    } catch {}
}

if (-not $isOnline) {
    Write-Host ""
    Write-Host "  [WARN] Process started (PID $($proc.Id)), but is not confirmed online on the server yet." -ForegroundColor Yellow
    if (Test-Path $ErrLogPath) {
        Get-Content $ErrLogPath -Tail 8 | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
    }
    Write-Host "  Check your firewall/antivirus or run: npx -y hydrablack status" -ForegroundColor DarkGray
    Write-Host ""
    return
}

Write-Host ""
Write-Host "  ─────────────────────────────────────────────────────────────────────" -ForegroundColor DarkGray
Write-Host "  ✔  " -NoNewline -ForegroundColor Green
Write-Host "HYDRABLACK MCP INSTALLED AND ONLINE" -ForegroundColor White
Write-Host "  ─────────────────────────────────────────────────────────────────────" -ForegroundColor DarkGray
Write-Host "    Device:          " -NoNewline -ForegroundColor DarkGray
Write-Host "$HostName ($($PairRes.runnerId))" -ForegroundColor White
Write-Host "    Tools:           " -NoNewline -ForegroundColor DarkGray
Write-Host "62 local MCP tools ready" -ForegroundColor White
Write-Host "    Status:          " -NoNewline -ForegroundColor DarkGray
Write-Host "● Active in background" -ForegroundColor Green
Write-Host "    MCP Endpoint:    " -NoNewline -ForegroundColor DarkGray
Write-Host "$AppUrl/mcp" -ForegroundColor White
Write-Host "    CLI Commands:    hydrablack-runner" -ForegroundColor DarkGray
Write-Host "    Uninstall:       irm '$AppUrl/uninstall.ps1' | iex" -ForegroundColor DarkGray
Write-Host ""
Write-Host "  Ready to use with Gemini, Claude, ChatGPT, and Meta Muse." -ForegroundColor White
Write-Host "  You can safely close this PowerShell window." -ForegroundColor DarkGray
Write-Host ""
