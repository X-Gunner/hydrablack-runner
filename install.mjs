#!/usr/bin/env node
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP_URL = process.env.HYDRABLACK_APP_URL || "https://hydrablack.com";
const GATEWAY_URL = process.env.HYDRABLACK_GATEWAY_URL || "https://hydrablack.com";
const args = process.argv.slice(2);
const pairToken = args.find((a) => !a.startsWith("-")) || "";
const isFullRoot = args.includes("--full") || args.includes("full");
const disableOta = args.includes("--disable-ota") || process.env.HYDRABLACK_DISABLE_OTA === "1";

if (!pairToken) {
  console.error("Uso: node install.mjs <hb_pair_token> [--full] [--disable-ota]");
  process.exit(1);
}

async function main() {
  const hostname = os.hostname() || "local-runner";
  const platform = process.platform + "-" + process.arch;
  const installDir = path.join(os.homedir(), ".hydrablack");
  fs.mkdirSync(installDir, { recursive: true });

  console.log("Emparejando equipo '" + hostname + "' (" + platform + ")...");
  const pairRes = await fetch(GATEWAY_URL + "/runners/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pairingToken: pairToken,
      hostname,
      platform,
      version: "5.6.0",
    }),
  });

  const data = await pairRes.json().catch(() => ({}));
  if (!pairRes.ok || !data.ok || !data.runnerId || !data.runnerToken) {
    console.error("Error al vincular runner:", data.error || pairRes.statusText);
    process.exit(1);
  }

  const rootDrive = path.parse(os.homedir()).root || "/";
  const allowedRoots = isFullRoot ? [rootDrive] : [os.homedir(), os.tmpdir()];
  const configPath = path.join(installDir, "config.json");
  const cfg = {
    gatewayUrl: GATEWAY_URL,
    runnerId: data.runnerId,
    runnerToken: data.runnerToken,
    allowedRoots,
    ...(disableOta ? { autoUpdate: false } : {}),
  };
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });

  const agentPath = path.join(installDir, "agent.mjs");
  console.log("Descargando agente local y verificando SHA-256...");
  const agentRes = await fetch(APP_URL + "/runner-agent.mjs");
  if (!agentRes.ok) {
    console.error("No se pudo descargar el agente:", agentRes.status);
    process.exit(1);
  }
  const expectedSha = (agentRes.headers.get("x-runner-sha256") || "").trim().toLowerCase();
  const agentCode = await agentRes.text();
  if (expectedSha) {
    const actualSha = crypto.createHash("sha256").update(agentCode, "utf8").digest("hex");
    if (actualSha !== expectedSha) {
      console.error("Error de integridad: checksum SHA-256 inválido.");
      process.exit(1);
    }
  }
  fs.writeFileSync(agentPath, agentCode, { encoding: "utf8", mode: 0o755 });

  const logPath = path.join(installDir, "runner.log");
  const out = fs.openSync(logPath, "a");
  const child = spawn(process.execPath, [agentPath], {
    detached: true,
    stdio: ["ignore", out, out],
    windowsHide: true,
  });
  child.unref();

  console.log("Listo. Equipo conectado (" + data.runnerId + ").");
  console.log("Carpetas habilitadas:", allowedRoots.join(", "));
}

main().catch((err) => {
  console.error("Error fatal:", err.message || err);
  process.exit(1);
});
