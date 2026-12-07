import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CLI_VERSION = "5.6.3";
export const DEFAULT_APP_URL = "https://hydrablack.com";

export function assertSupportedNodeVersion(nodeVersion = process.versions.node) {
  const major = Number.parseInt(String(nodeVersion).split(".")[0] ?? "0", 10);
  if (!Number.isFinite(major) || major < 18) {
    throw new Error(
      `HydraBlack requires Node.js 18 or higher (detected: v${nodeVersion}). Download Node LTS at https://nodejs.org`,
    );
  }
}

export function assertSafeOriginUrl(rawUrl, fieldName = "URL") {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new Error(`Invalid ${fieldName}.`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${fieldName}: ${trimmed}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${fieldName} must not contain embedded credentials.`);
  }
  const isLocal =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new Error(`${fieldName} must use HTTPS (${trimmed}).`);
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

export function assertSafeVerificationUrl(rawVerificationUrl, expectedAppUrl) {
  const trimmed = String(rawVerificationUrl ?? "").trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) {
    throw new Error("Invalid verification URL received from server.");
  }
  const expectedOrigin = new URL(assertSafeOriginUrl(expectedAppUrl, "appUrl")).origin;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Malformed verification URL.");
  }
  if (parsed.origin !== expectedOrigin) {
    throw new Error(
      `Verification URL rejected due to unexpected origin (${parsed.origin} !== ${expectedOrigin}).`,
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Disallowed protocol in verification URL.");
  }
  return parsed.toString();
}

export function resolveInstallPaths(env = process.env, homedir = os.homedir()) {
  const installDir = env.HYDRABLACK_HOME
    ? path.resolve(env.HYDRABLACK_HOME)
    : path.join(homedir, ".hydrablack");
  return {
    installDir,
    configPath: env.HYDRABLACK_CONFIG
      ? path.resolve(env.HYDRABLACK_CONFIG)
      : path.join(installDir, "config.json"),
    agentPath: path.join(installDir, "agent.mjs"),
    pidPath: path.join(installDir, "runner.pid"),
    logPath: path.join(installDir, "runner.log"),
    errLogPath: path.join(installDir, "runner-err.log"),
    vbsPath: path.join(installDir, "start-hidden.vbs"),
    ps1Path: path.join(installDir, "start-runner.ps1"),
  };
}

export function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // Best-effort permission tightening
    }
  }
}

export function writeFileAtomic(filePath, content, mode = 0o600) {
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${crypto.randomBytes(6).toString("hex")}`,
  );
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Best-effort
    }
  }
  fs.renameSync(tmpPath, filePath);
}

export function readConfigSafe(configPath) {
  try {
    const raw = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function computeHardwareFingerprint() {
  const hostname = os.hostname() || "local-workstation";
  let username = "";
  try {
    username = os.userInfo().username || "";
  } catch {
    username = "";
  }
  const nets = Object.values(os.networkInterfaces()).flat();
  const mac =
    nets.find((iface) => iface && !iface.internal && iface.mac && iface.mac !== "00:00:00:00:00:00")
      ?.mac || "";
  return crypto
    .createHash("sha256")
    .update([hostname, username, mac].join("|"))
    .digest("hex")
    .slice(0, 32);
}

export function computeMachineFingerprint() {
  try {
    if (process.platform === "linux") {
      for (const idFile of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
        if (fs.existsSync(idFile)) {
          const raw = fs.readFileSync(idFile, "utf8").trim();
          if (raw) {
            return crypto.createHash("sha256").update(`hb:${raw}`).digest("hex");
          }
        }
      }
    } else if (process.platform === "darwin") {
      const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
        encoding: "utf8",
        timeout: 3000,
      });
      const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (match?.[1]) {
        return crypto.createHash("sha256").update(`hb:${match[1]}`).digest("hex");
      }
    } else if (process.platform === "win32") {
      const out = execFileSync(
        "reg.exe",
        ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
        { encoding: "utf8", timeout: 3000, windowsHide: true },
      );
      const match = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
      if (match?.[1]?.trim()) {
        return crypto.createHash("sha256").update(`hb:${match[1].trim()}`).digest("hex");
      }
    }
  } catch {
    // Fallback below
  }
  return crypto.createHash("sha256").update(`hb:${computeHardwareFingerprint()}`).digest("hex");
}

export function resolvePlatformSlug() {
  const archMap = { x64: "amd64", arm64: "arm64", ia32: "x86" };
  const mappedArch = archMap[process.arch] ?? process.arch;
  return `${process.platform}-${mappedArch}`;
}

export function readPidSafe(pidPath) {
  try {
    const raw = fs.readFileSync(pidPath, "utf8").trim();
    const pid = Number.parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return null;
    return pid;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && typeof err === "object" && err.code === "EPERM");
  }
}

export async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function stopDaemonProcess(
  pidPath,
  { stopSystemService = !process.env.HYDRABLACK_HOME } = {},
) {
  if (stopSystemService && process.platform === "linux") {
    try {
      execFileSync("systemctl", ["--user", "stop", "hydrablack-runner.service"], {
        stdio: "ignore",
        timeout: 4000,
      });
    } catch {
      // Ignore if systemd user service is not installed or unavailable
    }
  } else if (stopSystemService && process.platform === "darwin") {
    try {
      const plistPath = path.join(
        os.homedir(),
        "Library",
        "LaunchAgents",
        "com.hydrablack.runner.plist",
      );
      if (fs.existsSync(plistPath)) {
        execFileSync("launchctl", ["unload", plistPath], {
          stdio: "ignore",
          timeout: 4000,
        });
      }
    } catch {
      // Ignore if LaunchAgent is not loaded
    }
  }
  const pid = readPidSafe(pidPath);
  if (pid && isProcessAlive(pid)) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Ignore already exited
    }
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && isProcessAlive(pid)) {
      await sleep(150);
    }
    if (isProcessAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ignore
      }
    }
  }
  try {
    fs.rmSync(pidPath, { force: true });
  } catch {
    // Ignore
  }
  return Boolean(pid);
}

export function openUrlInBrowser(safeUrl) {
  try {
    let child;
    if (process.platform === "win32") {
      child = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", safeUrl], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
    } else if (process.platform === "darwin") {
      child = spawn("open", [safeUrl], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [safeUrl], { detached: true, stdio: "ignore" });
    }
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizePathForScript(p) {
  return String(p).replace(/[\r\n\0"]/g, "");
}

function escapePsSingleQuoted(p) {
  return sanitizePathForScript(p).replace(/'/g, "''");
}

export function buildWindowsAutostartPs1({ nodeExe, agentPath, pidPath, logPath, errLogPath }) {
  const safeNode = escapePsSingleQuoted(nodeExe);
  const safeAgent = escapePsSingleQuoted(agentPath);
  const safePid = escapePsSingleQuoted(pidPath);
  const safeLog = escapePsSingleQuoted(logPath);
  const safeErr = escapePsSingleQuoted(errLogPath);
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$NodeExe = '${safeNode}'`,
    `$AgentPath = '${safeAgent}'`,
    `$PidPath = '${safePid}'`,
    `$LogPath = '${safeLog}'`,
    `$ErrLogPath = '${safeErr}'`,
    "if (Test-Path $PidPath) {",
    "  $existingPid = (Get-Content $PidPath -Raw).Trim()",
    "  if ($existingPid -match '^\\d+$') {",
    "    $p = Get-Process -Id ([int]$existingPid) -ErrorAction SilentlyContinue",
    "    if ($p -and $p.ProcessName -like 'node*') { exit 0 }",
    "  }",
    "}",
    '$running = Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like "*$AgentPath*" }',
    "if ($running) { exit 0 }",
    "$QuotedAgent = '\"' + $AgentPath + '\"'",
    "$proc = Start-Process -FilePath $NodeExe -ArgumentList $QuotedAgent -WindowStyle Hidden -RedirectStandardOutput $LogPath -RedirectStandardError $ErrLogPath -PassThru",
    "if ($proc -and $proc.Id) { Set-Content -Path $PidPath -Value $proc.Id -Encoding Ascii }",
    "",
  ].join("\r\n");
}

export function buildWindowsAutostartVbs(nodeExe, agentPath) {
  const safeNode = sanitizePathForScript(nodeExe);
  const safeAgent = sanitizePathForScript(agentPath);
  return [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run """${safeNode}"" ""${safeAgent}""", 0, False`,
    "",
  ].join("\r\n");
}

export function configureAutostart({
  nodeExe,
  agentPath,
  installDir,
  vbsPath,
  ps1Path = path.join(installDir, "start-runner.ps1"),
  pidPath = path.join(installDir, "runner.pid"),
  logPath = path.join(installDir, "runner.log"),
  errLogPath = path.join(installDir, "runner-err.log"),
  alreadyRunning = false,
}) {
  try {
    if (process.platform === "win32") {
      // Remove legacy .vbs autostart script (often blocked by Windows 11 24H2+ / Defender)
      try {
        fs.rmSync(vbsPath, { force: true });
      } catch {
        // Ignore
      }
      const ps1Content = buildWindowsAutostartPs1({
        nodeExe,
        agentPath,
        pidPath,
        logPath,
        errLogPath,
      });
      writeFileAtomic(ps1Path, ps1Content, 0o600);
      const launchCmd = `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${sanitizePathForScript(ps1Path)}"`;

      let scheduledTaskOk = false;
      try {
        execFileSync(
          "schtasks.exe",
          [
            "/Create",
            "/F",
            "/SC",
            "ONLOGON",
            "/RL",
            "LIMITED",
            "/TN",
            "HydraBlackRunner",
            "/TR",
            launchCmd,
          ],
          { stdio: "ignore", windowsHide: true, timeout: 5000 },
        );
        scheduledTaskOk = true;
      } catch {
        // Fall through to HKCU Run key below
      }

      if (scheduledTaskOk) {
        // Avoid dual-trigger logon race between Task Scheduler and HKCU Run key
        try {
          execFileSync(
            "reg.exe",
            [
              "delete",
              "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
              "/v",
              "HydraBlackRunner",
              "/f",
            ],
            { stdio: "ignore", windowsHide: true, timeout: 4000 },
          );
        } catch {
          // Ignore if legacy Run value was absent
        }
        return { enabled: true, method: "windows-schtasks" };
      }

      let regRunOk = false;
      try {
        execFileSync(
          "reg.exe",
          [
            "add",
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            "/v",
            "HydraBlackRunner",
            "/t",
            "REG_SZ",
            "/d",
            launchCmd,
            "/f",
          ],
          { stdio: "ignore", windowsHide: true, timeout: 4000 },
        );
        regRunOk = true;
      } catch {
        // Ignore if blocked by policy
      }

      if (regRunOk) {
        return { enabled: true, method: "windows-registry-ps1" };
      }
      return { enabled: false, method: "background-process" };
    }

    if (process.platform === "darwin") {
      const agentsDir = path.join(os.homedir(), "Library", "LaunchAgents");
      const plistPath = path.join(agentsDir, "com.hydrablack.runner.plist");
      fs.mkdirSync(agentsDir, { recursive: true });
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.hydrablack.runner</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeExe)}</string>
    <string>${escapeXml(agentPath)}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${escapeXml(logPath)}</string>
  <key>StandardErrorPath</key><string>${escapeXml(errLogPath)}</string>
</dict>
</plist>
`;
      writeFileAtomic(plistPath, plist, 0o644);
      // Avoid spawning a second duplicate agent if startDaemonAndVerify already launched one;
      // LaunchAgent RunAtLoad will take over cleanly on next login.
      if (!alreadyRunning) {
        try {
          execFileSync("launchctl", ["unload", plistPath], { stdio: "ignore", timeout: 4000 });
        } catch {
          // Ignore if not previously loaded
        }
        execFileSync("launchctl", ["load", "-w", plistPath], { stdio: "ignore", timeout: 4000 });
      }
      return { enabled: true, method: "macos-launchagent" };
    }

    if (process.platform === "linux") {
      let systemdEnabled = false;
      try {
        const systemdDir = path.join(os.homedir(), ".config", "systemd", "user");
        const unitPath = path.join(systemdDir, "hydrablack-runner.service");
        fs.mkdirSync(systemdDir, { recursive: true });
        const unit = `[Unit]
Description=HydraBlack MCP Local Runner
After=network-online.target

[Service]
Type=simple
ExecStart="${sanitizePathForScript(nodeExe)}" "${sanitizePathForScript(agentPath)}"
Restart=always
RestartSec=3
StandardOutput=append:${sanitizePathForScript(logPath)}
StandardError=append:${sanitizePathForScript(errLogPath)}

[Install]
WantedBy=default.target
`;
        writeFileAtomic(unitPath, unit, 0o644);
        execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore", timeout: 4000 });
        execFileSync("systemctl", ["--user", "enable", "hydrablack-runner.service"], {
          stdio: "ignore",
          timeout: 4000,
        });
        systemdEnabled = true;
      } catch {
        // Fallback to XDG desktop autostart below
      }

      if (systemdEnabled) {
        return { enabled: true, method: "linux-systemd" };
      }

      const autostartDir = path.join(os.homedir(), ".config", "autostart");
      const desktopPath = path.join(autostartDir, "hydrablack-runner.desktop");
      fs.mkdirSync(autostartDir, { recursive: true });
      const desktopEntry = `[Desktop Entry]
Type=Application
Name=HydraBlack MCP Runner
Comment=Local encrypted MCP agent for HydraBlack
Exec="${sanitizePathForScript(nodeExe)}" "${sanitizePathForScript(agentPath)}"
Terminal=false
Hidden=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
`;
      writeFileAtomic(desktopPath, desktopEntry, 0o644);
      return { enabled: true, method: "linux-xdg-autostart" };
    }
  } catch {
    // Non-fatal: daemon still runs via direct background spawn
  }
  return { enabled: false, method: "background-process" };
}

export function removeAutostart({
  vbsPath,
  ps1Path = path.join(path.dirname(vbsPath), "start-runner.ps1"),
}) {
  try {
    if (process.platform === "win32") {
      try {
        execFileSync("schtasks.exe", ["/Delete", "/TN", "HydraBlackRunner", "/F"], {
          stdio: "ignore",
          windowsHide: true,
          timeout: 4000,
        });
      } catch {
        // Ignore if task does not exist
      }
      try {
        execFileSync(
          "reg.exe",
          [
            "delete",
            "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            "/v",
            "HydraBlackRunner",
            "/f",
          ],
          { stdio: "ignore", windowsHide: true, timeout: 4000 },
        );
      } catch {
        // Ignore if missing
      }
      fs.rmSync(vbsPath, { force: true });
      fs.rmSync(ps1Path, { force: true });
    } else if (process.platform === "darwin") {
      const plistPath = path.join(
        os.homedir(),
        "Library",
        "LaunchAgents",
        "com.hydrablack.runner.plist",
      );
      try {
        execFileSync("launchctl", ["unload", plistPath], { stdio: "ignore", timeout: 4000 });
      } catch {
        // Ignore
      }
      fs.rmSync(plistPath, { force: true });
    } else if (process.platform === "linux") {
      const unitPath = path.join(
        os.homedir(),
        ".config",
        "systemd",
        "user",
        "hydrablack-runner.service",
      );
      try {
        execFileSync("systemctl", ["--user", "stop", "hydrablack-runner.service"], {
          stdio: "ignore",
          timeout: 4000,
        });
        execFileSync("systemctl", ["--user", "disable", "hydrablack-runner.service"], {
          stdio: "ignore",
          timeout: 4000,
        });
      } catch {
        // Ignore
      }
      fs.rmSync(unitPath, { force: true });
      fs.rmSync(path.join(os.homedir(), ".config", "autostart", "hydrablack-runner.desktop"), {
        force: true,
      });
      try {
        execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore", timeout: 4000 });
      } catch {
        // Ignore
      }
    }
  } catch {
    // Best-effort cleanup
  }
}

export function readNewLogTail(filePath, startOffset = 0, maxBytes = 4096) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size <= startOffset) return "";
    const readFrom = Math.max(startOffset, stat.size - maxBytes);
    const len = stat.size - readFrom;
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, readFrom);
      return buf.toString("utf8").trim();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

export async function verifyRunnerOnServer({ appUrl, runnerId, runnerToken, timeoutMs = 5000 }) {
  try {
    const res = await fetch(`${appUrl}/api/runners/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runnerId, runnerToken }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { linked: false, online: false, httpStatus: res.status };
    const json = await res.json().catch(() => null);
    if (!json || typeof json !== "object") return { linked: false, online: false };
    return {
      linked: json.linked === true,
      online: typeof json.online === "boolean" ? json.online : json.status === "online",
      name: typeof json.name === "string" ? json.name : undefined,
      status: typeof json.status === "string" ? json.status : "offline",
    };
  } catch {
    return { linked: false, online: false, networkError: true };
  }
}

export async function startDaemonAndVerify({
  nodeExe = process.execPath,
  agentPath,
  pidPath,
  logPath,
  errLogPath,
  env = process.env,
  appUrl,
  runnerId,
  runnerToken,
  waitTimeoutMs = 12_000,
}) {
  ensurePrivateDir(path.dirname(agentPath));
  // Cap log size before appending so long-lived machines never accumulate unbounded logs
  for (const p of [logPath, errLogPath]) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).size > 2 * 1024 * 1024) {
        fs.truncateSync(p, 0);
      }
    } catch {
      // Ignore truncation failure
    }
  }
  const errStartOffset = fs.existsSync(errLogPath) ? fs.statSync(errLogPath).size : 0;

  const outFd = fs.openSync(logPath, "a");
  const errFd = fs.openSync(errLogPath, "a");
  let child;
  try {
    child = spawn(nodeExe, [agentPath], {
      detached: true,
      stdio: ["ignore", outFd, errFd],
      windowsHide: true,
      env,
    });
    child.unref();
  } finally {
    fs.closeSync(outFd);
    fs.closeSync(errFd);
  }

  if (!child.pid) {
    return {
      ok: false,
      reason: "spawn_failed",
      pid: null,
      errorTail: readNewLogTail(errLogPath, errStartOffset),
    };
  }

  writeFileAtomic(pidPath, `${child.pid}\n`, 0o600);

  const deadline = Date.now() + waitTimeoutMs;
  while (Date.now() < deadline) {
    await sleep(450);
    if (!isProcessAlive(child.pid)) {
      return {
        ok: false,
        reason: "exited",
        pid: child.pid,
        errorTail: readNewLogTail(errLogPath, errStartOffset),
      };
    }

    if (appUrl && runnerId && runnerToken) {
      const status = await verifyRunnerOnServer({
        appUrl,
        runnerId,
        runnerToken,
        timeoutMs: 3000,
      });
      if (status.linked && status.online) {
        return { ok: true, pid: child.pid, online: true };
      }
    }
  }

  const alive = isProcessAlive(child.pid);
  const errorTail = readNewLogTail(errLogPath, errStartOffset);
  if (!alive) {
    return { ok: false, reason: "exited", pid: child.pid, errorTail };
  }
  return { ok: false, reason: "offline_timeout", pid: child.pid, errorTail };
}
