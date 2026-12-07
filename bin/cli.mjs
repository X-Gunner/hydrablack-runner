#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_VERSION,
  DEFAULT_APP_URL,
  assertSafeOriginUrl,
  assertSafeVerificationUrl,
  assertSupportedNodeVersion,
  computeHardwareFingerprint,
  computeMachineFingerprint,
  configureAutostart,
  ensurePrivateDir,
  isProcessAlive,
  openUrlInBrowser,
  readConfigSafe,
  readNewLogTail,
  readPidSafe,
  removeAutostart,
  resolveInstallPaths,
  resolvePlatformSlug,
  sleep,
  startDaemonAndVerify,
  stopDaemonProcess,
  verifyRunnerOnServer,
  writeFileAtomic,
} from "../lib/platform.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUNDLED_AGENT_PATH = path.resolve(__dirname, "../lib/agent.mjs");

const USE_COLOR = Boolean(process.stdout.isTTY && !process.env.NO_COLOR);
const c = {
  bold: (s) => (USE_COLOR ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s) => (USE_COLOR ? `\x1b[90m${s}\x1b[0m` : s),
  green: (s) => (USE_COLOR ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s) => (USE_COLOR ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s) => (USE_COLOR ? `\x1b[31m${s}\x1b[0m` : s),
};

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {
    full: false,
    force: false,
    noAutostart: process.env.HYDRABLACK_NO_AUTOSTART === "1",
    disableOta: process.env.HYDRABLACK_DISABLE_OTA === "1",
    token: "",
    appUrl: process.env.HYDRABLACK_APP_URL || DEFAULT_APP_URL,
    gatewayUrl: process.env.HYDRABLACK_GATEWAY_URL || "",
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
    } else if (arg === "-v" || arg === "--version") {
      flags.version = true;
    } else if (arg === "--full") {
      flags.full = true;
    } else if (arg === "--force") {
      flags.force = true;
    } else if (arg === "--no-autostart") {
      flags.noAutostart = true;
    } else if (arg === "--disable-ota") {
      flags.disableOta = true;
    } else if (arg === "--token" && argv[i + 1]) {
      flags.token = String(argv[++i]).trim();
    } else if (arg.startsWith("--token=")) {
      flags.token = arg.slice("--token=".length).trim();
    } else if (arg === "--app-url" && argv[i + 1]) {
      flags.appUrl = String(argv[++i]).trim();
    } else if (arg.startsWith("--app-url=")) {
      flags.appUrl = arg.slice("--app-url=".length).trim();
    } else if (arg === "--gateway-url" && argv[i + 1]) {
      flags.gatewayUrl = String(argv[++i]).trim();
    } else if (arg.startsWith("--gateway-url=")) {
      flags.gatewayUrl = arg.slice("--gateway-url=".length).trim();
    } else if (!arg.startsWith("-")) {
      positionals.push(arg);
    }
  }

  return {
    command: (positionals[0] || "connect").toLowerCase(),
    flags,
  };
}

function printHeader() {
  console.log("");
  console.log(
    `  ${c.bold("HYDRABLACK MCP")}  ${c.dim(`·  v${CLI_VERSION}  ·  ${resolvePlatformSlug()}`)}`,
  );
  console.log(c.dim("  ─────────────────────────────────────────────────────────────────"));
  console.log("");
}

function printHelp() {
  printHeader();
  console.log("  Usage:");
  console.log(
    `    ${c.bold("npx -y hydrablack")}                Connect this machine and start the local agent`,
  );
  console.log(
    `    ${c.bold("npx -y hydrablack status")}         Check local process and live online status`,
  );
  console.log(
    `    ${c.bold("npx -y hydrablack logs")}           Show recent output logs from the agent`,
  );
  console.log(
    `    ${c.bold("npx -y hydrablack restart")}        Restart the agent and verify connection`,
  );
  console.log(`    ${c.bold("npx -y hydrablack stop")}           Stop the local background agent`);
  console.log(
    `    ${c.bold("npx -y hydrablack uninstall")}      Unlink device and remove ~/.hydrablack`,
  );
  console.log("");
  console.log("  Options:");
  console.log("    --full                 Allow access to the full filesystem / root drive");
  console.log("    --force                Force a fresh device pairing");
  console.log("    --token <hb_pair_...>  Pair headlessly without a browser (CI / VPS)");
  console.log("    --no-autostart         Do not register OS login autostart");
  console.log("    --disable-ota          Disable automatic OTA agent updates");
  console.log("    -v, --version          Show CLI version");
  console.log("    -h, --help             Show this help message");
  console.log("");
}

function installBundledAgent(agentPath) {
  if (!fs.existsSync(BUNDLED_AGENT_PATH)) {
    throw new Error(`Bundled agent not found at ${BUNDLED_AGENT_PATH}`);
  }
  const source = fs.readFileSync(BUNDLED_AGENT_PATH, "utf8");
  writeFileAtomic(agentPath, source, 0o755);
}

function printConnectedSummary({ name, runnerId, appUrl, allowedRoots }) {
  console.log("");
  console.log(c.dim("  ─────────────────────────────────────────────────────────────────"));
  console.log(`  ${c.green("✔")}  ${c.bold("HYDRABLACK MCP CONNECTED AND ONLINE")}`);
  console.log(c.dim("  ─────────────────────────────────────────────────────────────────"));
  console.log(`    ${c.dim("Device:")}          ${name} (${runnerId})`);
  console.log(`    ${c.dim("Status:")}          ${c.green("● Online in background")}`);
  console.log(`    ${c.dim("Folders:")}         ${allowedRoots.join(", ")}`);
  console.log(`    ${c.dim("MCP Endpoint:")}    ${appUrl}/mcp`);
  console.log(`    ${c.dim("Commands:")}        npx -y hydrablack status | logs | uninstall`);
  console.log("");
  console.log("  Ready to use with Gemini, Claude, ChatGPT, and Meta Muse.");
  console.log(c.dim("  You can safely close this terminal."));
  console.log("");
}

function printStartFailure(result, errLogPath) {
  console.error("");
  if (result.reason === "exited") {
    console.error(`  ${c.red("✖")} ${c.bold("The local agent stopped unexpectedly on startup.")}`);
  } else {
    console.error(
      `  ${c.yellow("!")} ${c.bold("The agent started locally, but is not online on the server yet.")}`,
    );
    console.error(
      c.dim(
        "    Check your internet connection, proxy, or outbound HTTPS (port 443) firewall rules.",
      ),
    );
  }
  if (result.errorTail) {
    console.error("");
    console.error(c.dim("  runner-err.log tail:"));
    for (const line of result.errorTail.split("\n").slice(-10)) {
      console.error(`    ${c.red(line)}`);
    }
  }
  console.error("");
  console.error(c.dim(`  Full log: ${errLogPath}`));
  console.error(c.dim("  Run: npx -y hydrablack logs"));
  console.error("");
}

async function runConnect(flags) {
  const appUrl = assertSafeOriginUrl(flags.appUrl, "appUrl");
  const gatewayUrl = assertSafeOriginUrl(flags.gatewayUrl || appUrl, "gatewayUrl");
  const paths = resolveInstallPaths();
  ensurePrivateDir(paths.installDir);
  printHeader();

  // 0. Check if already linked on this machine (unless --force or explicit --token)
  if (!flags.force && !flags.token) {
    const existingCfg = readConfigSafe(paths.configPath);
    if (existingCfg?.runnerId && existingCfg?.runnerToken) {
      const verified = await verifyRunnerOnServer({
        appUrl,
        runnerId: existingCfg.runnerId,
        runnerToken: existingCfg.runnerToken,
      });
      if (verified.linked) {
        installBundledAgent(paths.agentPath);
        // Normalize UTF-8 no-BOM config cleanly
        writeFileAtomic(paths.configPath, JSON.stringify(existingCfg, null, 2), 0o600);
        await stopDaemonProcess(paths.pidPath);

        const startRes = await startDaemonAndVerify({
          agentPath: paths.agentPath,
          pidPath: paths.pidPath,
          logPath: paths.logPath,
          errLogPath: paths.errLogPath,
          env: {
            ...process.env,
            HYDRABLACK_HOME: paths.installDir,
            HYDRABLACK_CONFIG: paths.configPath,
          },
          appUrl,
          runnerId: existingCfg.runnerId,
          runnerToken: existingCfg.runnerToken,
        });
        if (!flags.noAutostart) {
          configureAutostart({
            nodeExe: process.execPath,
            agentPath: paths.agentPath,
            installDir: paths.installDir,
            vbsPath: paths.vbsPath,
            ps1Path: paths.ps1Path,
            pidPath: paths.pidPath,
            logPath: paths.logPath,
            errLogPath: paths.errLogPath,
            alreadyRunning: startRes.ok,
          });
        }
        if (!startRes.ok) {
          printStartFailure(startRes, paths.errLogPath);
          process.exit(1);
        }
        printConnectedSummary({
          name: verified.name || os.hostname() || "Local-PC",
          runnerId: existingCfg.runnerId,
          appUrl,
          allowedRoots: Array.isArray(existingCfg.allowedRoots)
            ? existingCfg.allowedRoots
            : [os.homedir(), os.tmpdir()],
        });
        return;
      }
    }
  }

  // 1. Obtain pairing token via browser Device Flow unless --token was passed
  let pairingToken = flags.token;
  const hostname = os.hostname() || "Local-Workstation";
  const platformSlug = resolvePlatformSlug();
  const machineFingerprint = computeMachineFingerprint();
  const hardwareFingerprint = computeHardwareFingerprint();

  if (!pairingToken) {
    console.log(`  ${c.dim("[1/2]")} Starting secure browser pairing...`);
    const devRes = await fetch(`${appUrl}/api/runners/device`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hostname,
        platform: platformSlug,
        machineFingerprint,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const devJson = await devRes.json().catch(() => ({}));
    if (!devRes.ok || !devJson.deviceCode || !devJson.userCode || !devJson.verificationUrl) {
      throw new Error(devJson.error || `Failed to start browser pairing (HTTP ${devRes.status}).`);
    }

    const safeVerifyUrl = assertSafeVerificationUrl(devJson.verificationUrl, appUrl);
    console.log("");
    console.log(`  │  ${c.green("●")} ${c.dim("Pairing code:")}  ${c.bold(devJson.userCode)}`);
    console.log(`  │    ${c.dim("Link:")} ${safeVerifyUrl}`);
    console.log("");

    openUrlInBrowser(safeVerifyUrl);

    const intervalMs = Math.max(1500, Number(devJson.intervalMs) || 2500);
    const maxAttempts = 120; // ~5 minutes
    const frames = ["|", "/", "-", "\\"];
    const startedAt = Date.now();

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      if (process.stdout.isTTY) {
        process.stdout.write(
          `\r  ${c.green(frames[attempt % frames.length])} ${c.dim(`Waiting for authorization in your browser (${elapsedSec}s)...   `)}`,
        );
      }

      await sleep(intervalMs);

      const pollRes = await fetch(
        `${appUrl}/api/runners/device?deviceCode=${encodeURIComponent(devJson.deviceCode)}`,
        { signal: AbortSignal.timeout(8000) },
      ).catch(() => null);

      if (!pollRes) continue;
      if (pollRes.status === 404) {
        throw new Error("Pairing code expired. Please run the command again.");
      }
      if (!pollRes.ok) continue;

      const pollJson = await pollRes.json().catch(() => null);
      if (pollJson?.status === "authorized" && pollJson.pairingToken) {
        pairingToken = pollJson.pairingToken;
        if (process.stdout.isTTY) {
          process.stdout.write(
            `\r  ${c.green("✔")} Authorization confirmed successfully.                  \n`,
          );
        } else {
          console.log("  ✔ Authorization confirmed successfully.");
        }
        break;
      }
    }

    if (!pairingToken) {
      throw new Error("Timed out waiting for device authorization.");
    }
  }

  // 2. Pair with Gateway
  console.log(`  ${c.dim("[2/2]")} Connecting your machine and verifying live session...`);
  const pairRes = await fetch(`${gatewayUrl}/runners/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pairingToken,
      hostname,
      platform: platformSlug,
      version: CLI_VERSION,
      hardwareFingerprint,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  const pairJson = await pairRes.json().catch(() => ({}));
  if (!pairRes.ok || !pairJson.ok || !pairJson.runnerId || !pairJson.runnerToken) {
    throw new Error(pairJson.error || `Failed to pair with gateway (HTTP ${pairRes.status}).`);
  }

  const rootDrive = path.parse(os.homedir()).root || "/";
  const allowedRoots = flags.full ? [rootDrive] : [os.homedir(), os.tmpdir()];
  const cfg = {
    appUrl,
    gatewayUrl,
    runnerId: pairJson.runnerId,
    runnerToken: pairJson.runnerToken,
    allowedRoots,
    ...(flags.disableOta ? { autoUpdate: false } : {}),
  };

  writeFileAtomic(paths.configPath, JSON.stringify(cfg, null, 2), 0o600);
  installBundledAgent(paths.agentPath);
  await stopDaemonProcess(paths.pidPath);

  const startRes = await startDaemonAndVerify({
    agentPath: paths.agentPath,
    pidPath: paths.pidPath,
    logPath: paths.logPath,
    errLogPath: paths.errLogPath,
    env: {
      ...process.env,
      HYDRABLACK_HOME: paths.installDir,
      HYDRABLACK_CONFIG: paths.configPath,
    },
    appUrl,
    runnerId: cfg.runnerId,
    runnerToken: cfg.runnerToken,
  });

  if (!flags.noAutostart) {
    configureAutostart({
      nodeExe: process.execPath,
      agentPath: paths.agentPath,
      installDir: paths.installDir,
      vbsPath: paths.vbsPath,
      ps1Path: paths.ps1Path,
      pidPath: paths.pidPath,
      logPath: paths.logPath,
      errLogPath: paths.errLogPath,
      alreadyRunning: startRes.ok,
    });
  }

  if (!startRes.ok) {
    printStartFailure(startRes, paths.errLogPath);
    process.exit(1);
  }

  printConnectedSummary({
    name: pairJson.name || hostname,
    runnerId: cfg.runnerId,
    appUrl,
    allowedRoots,
  });
}

async function runStatus(flags) {
  const paths = resolveInstallPaths();
  const cfg = readConfigSafe(paths.configPath);
  printHeader();
  if (!cfg?.runnerId || !cfg?.runnerToken) {
    console.log(`  ${c.yellow("●")} This machine is not linked yet.`);
    console.log(`    Run: ${c.bold("npx -y hydrablack")}`);
    console.log("");
    return;
  }

  const appUrl = assertSafeOriginUrl(cfg.appUrl || flags.appUrl || DEFAULT_APP_URL, "appUrl");
  const pid = readPidSafe(paths.pidPath);
  const localAlive = pid !== null && isProcessAlive(pid);
  const server = await verifyRunnerOnServer({
    appUrl,
    runnerId: cfg.runnerId,
    runnerToken: cfg.runnerToken,
  });

  console.log(`    ${c.dim("Device:")}          ${server.name || os.hostname()} (${cfg.runnerId})`);
  console.log(
    `    ${c.dim("Local process:")}   ${localAlive ? c.green(`Running (PID ${pid})`) : c.red("Stopped")}`,
  );
  console.log(
    `    ${c.dim("Remote status:")}   ${
      server.online
        ? c.green("● Online")
        : server.linked
          ? c.yellow("○ Disconnected")
          : c.red("✖ Unlinked or revoked")
    }`,
  );
  if (Array.isArray(cfg.allowedRoots)) {
    console.log(`    ${c.dim("Folders:")}         ${cfg.allowedRoots.join(", ")}`);
  }
  console.log("");
  if (!localAlive || !server.online) {
    console.log(`  To reconnect run: ${c.bold("npx -y hydrablack restart")}`);
    console.log("");
  }
}

async function runLogs() {
  const paths = resolveInstallPaths();
  printHeader();
  const out = readNewLogTail(paths.logPath, 0, 8192);
  const err = readNewLogTail(paths.errLogPath, 0, 8192);

  console.log(c.bold("  ── runner.log ──"));
  console.log(out || c.dim("  (no logs yet)"));
  console.log("");
  console.log(c.bold("  ── runner-err.log ──"));
  console.log(err || c.dim("  (no errors)"));
  console.log("");
}

async function runStop() {
  const paths = resolveInstallPaths();
  const hadPid = await stopDaemonProcess(paths.pidPath);
  console.log(
    hadPid
      ? `  ${c.green("✔")} HydraBlack agent stopped.`
      : `  ${c.dim("No running agent found.")}`,
  );
}

async function runRestart(flags) {
  const paths = resolveInstallPaths();
  const cfg = readConfigSafe(paths.configPath);
  if (!cfg?.runnerId || !cfg?.runnerToken) {
    await runConnect(flags);
    return;
  }
  const appUrl = assertSafeOriginUrl(cfg.appUrl || flags.appUrl || DEFAULT_APP_URL, "appUrl");
  printHeader();
  installBundledAgent(paths.agentPath);
  await stopDaemonProcess(paths.pidPath);
  const startRes = await startDaemonAndVerify({
    agentPath: paths.agentPath,
    pidPath: paths.pidPath,
    logPath: paths.logPath,
    errLogPath: paths.errLogPath,
    env: {
      ...process.env,
      HYDRABLACK_HOME: paths.installDir,
      HYDRABLACK_CONFIG: paths.configPath,
    },
    appUrl,
    runnerId: cfg.runnerId,
    runnerToken: cfg.runnerToken,
  });
  if (!flags.noAutostart) {
    configureAutostart({
      nodeExe: process.execPath,
      agentPath: paths.agentPath,
      installDir: paths.installDir,
      vbsPath: paths.vbsPath,
      ps1Path: paths.ps1Path,
      pidPath: paths.pidPath,
      logPath: paths.logPath,
      errLogPath: paths.errLogPath,
      alreadyRunning: startRes.ok,
    });
  }
  if (!startRes.ok) {
    printStartFailure(startRes, paths.errLogPath);
    process.exit(1);
  }
  printConnectedSummary({
    name: os.hostname() || "Local-PC",
    runnerId: cfg.runnerId,
    appUrl,
    allowedRoots: Array.isArray(cfg.allowedRoots) ? cfg.allowedRoots : [os.homedir(), os.tmpdir()],
  });
}

async function runUninstall(flags) {
  const paths = resolveInstallPaths();
  const cfg = readConfigSafe(paths.configPath);
  printHeader();

  await stopDaemonProcess(paths.pidPath);
  removeAutostart({ vbsPath: paths.vbsPath, ps1Path: paths.ps1Path });

  if (cfg?.runnerId && cfg?.runnerToken) {
    try {
      const appUrl = assertSafeOriginUrl(cfg.appUrl || flags.appUrl || DEFAULT_APP_URL, "appUrl");
      await fetch(`${appUrl}/api/runners/unlink`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runnerId: cfg.runnerId,
          runnerToken: cfg.runnerToken,
        }),
        signal: AbortSignal.timeout(6000),
      });
    } catch {
      // Proceed with local cleanup even if offline
    }
  }

  fs.rmSync(paths.installDir, { recursive: true, force: true });
  console.log(`  ${c.green("✔")} HydraBlack MCP completely uninstalled (zero leftovers).`);
  console.log("");
}

async function main() {
  assertSupportedNodeVersion();
  const { command, flags } = parseCliArgs(process.argv.slice(2));

  if (flags.version || command === "version") {
    console.log(`hydrablack v${CLI_VERSION}`);
    return;
  }
  if (flags.help || command === "help") {
    printHelp();
    return;
  }

  switch (command) {
    case "connect":
    case "start":
    case "login":
      await runConnect(flags);
      break;
    case "status":
      await runStatus(flags);
      break;
    case "logs":
      await runLogs();
      break;
    case "stop":
      await runStop();
      break;
    case "restart":
      await runRestart(flags);
      break;
    case "uninstall":
    case "remove":
      await runUninstall(flags);
      break;
    default:
      console.error(`  ${c.red("✖")} Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error("");
  console.error(`  ${c.red("✖")} ${err instanceof Error ? err.message : String(err)}`);
  console.error("");
  process.exit(1);
});
