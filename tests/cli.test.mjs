import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  assertSafeOriginUrl,
  assertSafeVerificationUrl,
  assertSupportedNodeVersion,
  buildWindowsAutostartPs1,
  buildWindowsAutostartVbs,
  isProcessAlive,
  readConfigSafe,
  writeFileAtomic,
} from "../lib/platform.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../bin/cli.mjs");

describe("hydrablack CLI security & cross-platform invariants", () => {
  it("enforces Node >= 18 and rejects legacy Node versions", () => {
    assert.doesNotThrow(() => assertSupportedNodeVersion("18.0.0"));
    assert.doesNotThrow(() => assertSupportedNodeVersion("20.18.0"));
    assert.doesNotThrow(() => assertSupportedNodeVersion("22.13.0"));
    assert.throws(() => assertSupportedNodeVersion("16.20.2"), /Node\.js 18/);
    assert.throws(() => assertSupportedNodeVersion("14.21.3"), /Node\.js 18/);
  });

  it("blocks insecure origins, credential URLs, and cross-origin verification URLs", () => {
    assert.equal(assertSafeOriginUrl("https://hydrablack.com/"), "https://hydrablack.com");
    assert.equal(assertSafeOriginUrl("http://127.0.0.1:3001/"), "http://127.0.0.1:3001");
    assert.throws(() => assertSafeOriginUrl("http://hydrablack.com"), /HTTPS/);
    assert.throws(() => assertSafeOriginUrl("https://user:pass@hydrablack.com"), /credentials/);
    assert.throws(() => assertSafeOriginUrl("https://hydrablack.com\r\ncalc"), /Invalid/);

    assert.equal(
      assertSafeVerificationUrl(
        "https://hydrablack.com/pair?code=ABC-123",
        "https://hydrablack.com",
      ),
      "https://hydrablack.com/pair?code=ABC-123",
    );
    assert.throws(
      () =>
        assertSafeVerificationUrl(
          "https://evil.example/pair?code=ABC-123",
          "https://hydrablack.com",
        ),
      /unexpected origin/,
    );
    assert.throws(
      () => assertSafeVerificationUrl("javascript:alert(1)", "https://hydrablack.com"),
      /unexpected origin|Malformed/,
    );
  });

  it("quotes Windows autostart VBS paths safely with spaces and strips injection chars", () => {
    const vbs = buildWindowsAutostartVbs(
      'C:\\Program Files\\nodejs\\node.exe"',
      "C:\\Users\\Dennis Romero\\.hydrablack\\agent.mjs\r\nMsgBox 1",
    );
    assert.match(
      vbs,
      /WshShell\.Run """C:\\Program Files\\nodejs\\node\.exe"" ""C:\\Users\\Dennis Romero\\\.hydrablack\\agent\.mjsMsgBox 1""", 0, False/,
    );
    assert.equal(vbs.trim().split("\r\n").length, 2);
  });

  it("builds VBS-free Windows PowerShell autostart script safely escaping spaces, quotes, and newlines", () => {
    const ps1 = buildWindowsAutostartPs1({
      nodeExe: "C:\\Program Files\\nodejs\\node.exe\r\n",
      agentPath: "C:\\Users\\O'Connor Dennis\\.hydrablack\\agent.mjs",
      pidPath: "C:\\Users\\O'Connor Dennis\\.hydrablack\\runner.pid",
      logPath: "C:\\Users\\O'Connor Dennis\\.hydrablack\\runner.log",
      errLogPath: "C:\\Users\\O'Connor Dennis\\.hydrablack\\runner-err.log",
    });
    assert.match(ps1, /\$NodeExe = 'C:\\Program Files\\nodejs\\node\.exe'/);
    assert.match(ps1, /\$AgentPath = 'C:\\Users\\O''Connor Dennis\\\.hydrablack\\agent\.mjs'/);
    assert.match(ps1, /Get-Process -Id/);
    assert.match(ps1, /-WindowStyle Hidden/);
  });

  it("writes config atomically without BOM and strips legacy BOM when reading", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hb-cli-bom-"));
    try {
      const cfgPath = path.join(tmp, "Dennis Romero", "config.json");
      writeFileAtomic(cfgPath, JSON.stringify({ runnerId: "run_1", runnerToken: "tok_1" }), 0o600);
      const raw = fs.readFileSync(cfgPath);
      assert.notEqual(raw[0], 0xef); // No UTF-8 BOM
      if (process.platform !== "win32") {
        const mode = fs.statSync(cfgPath).mode & 0o777;
        assert.equal(mode, 0o600);
      }
      // Also verify legacy BOM files still parse cleanly
      fs.writeFileSync(cfgPath, `\uFEFF{"runnerId":"run_bom","runnerToken":"tok_bom"}`, "utf8");
      const parsed = readConfigSafe(cfgPath);
      assert.equal(parsed?.runnerId, "run_bom");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("pairs, spawns real agent in a home dir with spaces, verifies live online status, and cleanly uninstalls", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hb-cli-e2e-"));
    const spacedHome = path.join(tmpRoot, "Dennis Romero", ".hydrablack");

    let runnerOnline = false;
    let pollHits = 0;
    let unlinked = false;
    const expectedToken = "hb_live_test_token_1234567890";
    const expectedRunnerId = "run_test_spaced_01";

    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const body = rawBody ? JSON.parse(rawBody) : {};

        if (req.method === "POST" && url.pathname === "/runners/pair") {
          assert.equal(body.pairingToken, "hb_pair_e2e_token");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              runnerId: expectedRunnerId,
              runnerToken: expectedToken,
              name: "LAPTOP-DENNIS",
            }),
          );
          return;
        }

        if (req.method === "GET" && url.pathname === "/runners/poll") {
          assert.equal(req.headers.authorization, `Bearer ${expectedToken}`);
          assert.equal(url.searchParams.get("runnerId"), expectedRunnerId);
          runnerOnline = true;
          pollHits += 1;
          // Hold poll briefly then reply 204 so the agent loops cleanly without spinning CPU
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(204, { "x-runner-version": "5.6.0" });
              res.end();
            }
          }, 400);
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/runners/verify") {
          const valid =
            body.runnerId === expectedRunnerId && body.runnerToken === expectedToken && !unlinked;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              linked: valid,
              online: valid && runnerOnline,
              status: valid && runnerOnline ? "online" : "offline",
              name: "LAPTOP-DENNIS",
            }),
          );
          return;
        }

        if (req.method === "POST" && url.pathname === "/api/runners/unlink") {
          if (body.runnerId === expectedRunnerId && body.runnerToken === expectedToken) {
            unlinked = true;
            runnerOnline = false;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, unlinked }));
          return;
        }

        res.writeHead(404);
        res.end();
      });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const env = {
      ...process.env,
      NO_COLOR: "1",
      HYDRABLACK_HOME: spacedHome,
      HYDRABLACK_DISABLE_OTA: "1",
    };

    let spawnedPid = null;
    try {
      // 1. Pair + launch real agent in spaced path + verify live online
      const connectOut = await execFileAsync(
        process.execPath,
        [CLI_PATH, "--token", "hb_pair_e2e_token", "--no-autostart", "--app-url", baseUrl],
        { env, timeout: 15_000 },
      );
      assert.match(connectOut.stdout, /HYDRABLACK MCP CONNECTED AND ONLINE/);
      assert.ok(pollHits >= 1, "Runner agent must have contacted /runners/poll");

      const pidRaw = fs.readFileSync(path.join(spacedHome, "runner.pid"), "utf8").trim();
      spawnedPid = Number.parseInt(pidRaw, 10);
      assert.ok(isProcessAlive(spawnedPid), "Spawned runner PID must be alive");

      // 2. Check status command reports online
      const statusOut = await execFileAsync(
        process.execPath,
        [CLI_PATH, "status", "--app-url", baseUrl],
        { env, timeout: 10_000 },
      );
      assert.match(statusOut.stdout, /Online/);
      assert.match(statusOut.stdout, /Running \(PID/);

      // 3. Uninstall unlinks remotely, kills daemon, and deletes spaced ~/.hydrablack
      const uninstallOut = await execFileAsync(
        process.execPath,
        [CLI_PATH, "uninstall", "--app-url", baseUrl],
        { env, timeout: 10_000 },
      );
      assert.match(uninstallOut.stdout, /completely uninstalled/);
      assert.equal(unlinked, true);
      assert.equal(fs.existsSync(spacedHome), false);
      assert.equal(isProcessAlive(spawnedPid), false);
      spawnedPid = null;
    } finally {
      if (spawnedPid && isProcessAlive(spawnedPid)) {
        try {
          process.kill(spawnedPid, "SIGKILL");
        } catch {
          // Ignore
        }
      }
      server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
