#!/usr/bin/env node
import { exec, execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const HYDRABLACK_DIR = process.env.HYDRABLACK_HOME || path.join(os.homedir(), ".hydrablack");
const CONFIG_PATH =
  process.env.HYDRABLACK_CONFIG || path.join(HYDRABLACK_DIR, "config.json");
const CHECKPOINTS_DIR = path.join(HYDRABLACK_DIR, "checkpoints");
const MEMORIES_DIR = path.join(HYDRABLACK_DIR, "memories");
const SKILLS_DIR = path.join(HYDRABLACK_DIR, "skills");
const SCREENSHOTS_DIR = path.join(HYDRABLACK_DIR, "screenshots");
const AGENT_VERSION = "5.6.0";
const MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const backgroundJobs = new Map();
const IS_WIN = process.platform === "win32";
let otaUpdating = false;

async function maybePerformOtaUpdate(gatewayUrl, remoteVersion, autoUpdateEnabled = true) {
  if (
    !autoUpdateEnabled ||
    process.env.HYDRABLACK_DISABLE_OTA === "1" ||
    process.env.HYDRABLACK_DISABLE_OTA === "true" ||
    otaUpdating ||
    !remoteVersion ||
    remoteVersion.localeCompare(AGENT_VERSION, undefined, { numeric: true }) <= 0
  ) {
    return;
  }
  otaUpdating = true;
  try {
    const scriptPath = process.argv[1];
    if (!scriptPath) return;
    console.log("[hydrablack-runner] Actualización OTA detectada (" + AGENT_VERSION + " -> " + remoteVersion + ")...");
    const res = await fetch(gatewayUrl + "/runner-agent.mjs", {
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return;
    const expectedSha256 = (res.headers.get("x-runner-sha256") || "").trim().toLowerCase();
    const code = await res.text();
    if (!code.includes("AGENT_VERSION") || code.length < 5000) return;
    if (!expectedSha256) {
      console.error("[hydrablack-runner] OTA omitida: falta cabecera x-runner-sha256 de integridad.");
      return;
    }
    const actualSha256 = crypto.createHash("sha256").update(code, "utf8").digest("hex");
    if (actualSha256 !== expectedSha256) {
      console.error("[hydrablack-runner] OTA abortada: checksum SHA-256 inválido.");
      return;
    }
    const tmpPath = scriptPath + ".ota-" + crypto.randomUUID().slice(0, 8);
    await fs.writeFile(tmpPath, code, { mode: 0o755 });
    await fs.rename(tmpPath, scriptPath);
    console.log("[hydrablack-runner] Agente actualizado a " + remoteVersion + ". Reiniciando...");
    // When running outside a process supervisor (systemd / launchd), self-spawn the updated script
    // before exiting so Windows and standalone background daemons come back online automatically.
    const underSupervisor = Boolean(process.env.INVOCATION_ID || process.env.XPC_SERVICE_NAME);
    if (!underSupervisor) {
      try {
        await fs.rm(path.join(HYDRABLACK_DIR, "runner.pid"), { force: true }).catch(() => {});
        const nextChild = spawn(process.execPath, [scriptPath], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: { ...process.env, HYDRABLACK_OTA_RESTART: "1" },
        });
        nextChild.unref();
      } catch (spawnErr) {
        console.error(
          "[hydrablack-runner] No se pudo relanzar tras OTA:",
          spawnErr instanceof Error ? spawnErr.message : spawnErr,
        );
      }
    }
    process.exit(0);
  } catch (err) {
    console.error("[hydrablack-runner] Fallo OTA no crítico:", err instanceof Error ? err.message : err);
  } finally {
    otaUpdating = false;
  }
}

async function parseEnvFileVars(dir) {
  const vars = {};
  for (const name of [".env.local", ".env"]) {
    try {
      const raw = await fs.readFile(path.join(dir, name), "utf8");
      for (const line of raw.split("\n")) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq === -1) continue;
        const k = t.slice(0, eq).trim();
        const v = t.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
        if (!(k in vars)) vars[k] = v;
      }
    } catch {}
  }
  return vars;
}

async function loadConfig() {
  const raw = (await fs.readFile(CONFIG_PATH, "utf8")).replace(/^\uFEFF/, "");
  const cfg = JSON.parse(raw);
  if (!cfg.gatewayUrl || !cfg.runnerId || !cfg.runnerToken) {
    throw new Error("Configuración incompleta en " + CONFIG_PATH);
  }
  const roots =
    Array.isArray(cfg.allowedRoots) && cfg.allowedRoots.length > 0
      ? cfg.allowedRoots.map((r) => path.resolve(r))
      : [os.homedir(), os.tmpdir()];
  return {
    gatewayUrl: String(cfg.gatewayUrl).replace(/\/$/, ""),
    runnerId: String(cfg.runnerId),
    runnerToken: String(cfg.runnerToken),
    allowedRoots: roots,
    autoUpdate: cfg.autoUpdate !== false,
  };
}

function resolveRealPathSafe(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    const parent = path.dirname(targetPath);
    if (parent === targetPath) return targetPath;
    try {
      return path.join(realpathSync(parent), path.basename(targetPath));
    } catch {
      return targetPath;
    }
  }
}

function assertNotProtectedSecretPath(resolved) {
  const home = os.homedir();
  const normalized = resolved.replace(/\\/g, "/");
  const homeNorm = home.replace(/\\/g, "/");

  // 1. Protect HydraBlack's own runner token config
  if (normalized === homeNorm + "/.hydrablack/config.json") {
    throw new Error("Acceso denegado: configuración interna de HydraBlack protegida.");
  }

  // 2. Protect pure private SSH keys (allows ~/.ssh/config, known_hosts, and *.pub)
  const sshPrefix = homeNorm + "/.ssh/";
  if (normalized.startsWith(sshPrefix)) {
    const base = path.basename(normalized);
    if (
      !base.endsWith(".pub") &&
      (base === "id_rsa" ||
        base === "id_ed25519" ||
        base === "id_ecdsa" ||
        base === "id_dsa" ||
        base.endsWith(".pem") ||
        base.endsWith(".key"))
    ) {
      throw new Error("Acceso denegado: llave privada SSH protegida (" + base + ").");
    }
  }

  // 3. Protect GPG private keys directory
  const gpgPrivate = homeNorm + "/.gnupg/private-keys-v1.d";
  if (normalized === gpgPrivate || normalized.startsWith(gpgPrivate + "/")) {
    throw new Error("Acceso denegado: llaves privadas GPG protegidas.");
  }

  // 4. Protect personal cloud, container & package-manager credential files inside $HOME
  const protectedHomeFiles = [
    "/.aws/credentials",
    "/.kube/config",
    "/.docker/config.json",
    "/.npmrc",
    "/.netrc",
    "/.git-credentials",
    "/.pypirc",
  ];
  for (const rel of protectedHomeFiles) {
    if (normalized === homeNorm + rel) {
      throw new Error("Acceso denegado: archivo de credenciales personales protegido (~" + rel + ").");
    }
  }
}

const DESTRUCTIVE_COMMAND_PATTERNS = [
  {
    re: /(?:^|[;&|]\s*)(?:sudo\s+)?rm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*[rR]|--recursive\s+--force|--force\s+--recursive)\s+(?:--no-preserve-root\s+)?(?:\/(?:\*|\s|$)|~(?:\/|\s|$)|\$HOME(?:\/|\s|$))/,
    reason: "Borrado recursivo destructivo de raíz o carpeta personal bloqueado.",
  },
  {
    re: /(?:^|[;&|]\s*)(?:sudo\s+)?mkfs(?:\.[a-z0-9]+)?\b/i,
    reason: "Formateo de disco (mkfs) bloqueado por seguridad.",
  },
  {
    re: /(?:^|[;&|]\s*)(?:sudo\s+)?dd\b[^;&|]*\bof=\/dev\/(?:sd[a-z]|nvme\d+n\d+|vd[a-z]|hd[a-z]|xvd[a-z]|disk\d+)/i,
    reason: "Escritura directa sobre dispositivo de disco (dd) bloqueada por seguridad.",
  },
  {
    re: /:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/,
    reason: "Fork bomb detectada y bloqueada por seguridad.",
  },
  {
    re: /(?:^|[;&|]\s*)(?:sudo\s+)?(?:shutdown|reboot|poweroff|halt|init\s+[06])\b/,
    reason: "Comando de apagado o reinicio del sistema bloqueado por seguridad.",
  },
  {
    re: /\.hydrablack[\/\\]config\.json\b/,
    reason: "Acceso directo a la configuración interna de HydraBlack bloqueado.",
  },
  {
    re: /\.ssh[\/\\](?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?!\.pub\b)/,
    reason: "Lectura directa de llave privada SSH bloqueada por seguridad.",
  },
];

function assertSafeCommand(command) {
  for (const rule of DESTRUCTIVE_COMMAND_PATTERNS) {
    if (rule.re.test(command)) {
      throw new Error("Comando bloqueado por protección de seguridad: " + rule.reason);
    }
  }
}

function assertAllowedPath(targetPath, allowedRoots) {
  const raw = String(targetPath || "").trim();
  if (!raw) throw new Error("Falta el parámetro 'path'.");
  const expanded = raw.startsWith("~") ? path.join(os.homedir(), raw.slice(1)) : raw;
  const resolved = resolveRealPathSafe(path.resolve(expanded));
  assertNotProtectedSecretPath(resolved);
  for (const root of allowedRoots) {
    const realRoot = resolveRealPathSafe(root);
    if (realRoot === "/" || realRoot === path.parse(resolved).root) return resolved;
    if (resolved === realRoot || resolved.startsWith(realRoot + path.sep)) {
      return resolved;
    }
  }
  throw new Error("Acceso denegado fuera de las carpetas permitidas: " + resolved);
}

function truncateText(text, maxBytes = MAX_OUTPUT_BYTES) {
  const buf = Buffer.from(String(text ?? ""), "utf8");
  if (buf.length <= maxBytes) return buf.toString("utf8");
  return buf.subarray(0, maxBytes).toString("utf8") + "\n... [salida truncada a 256 KB]";
}

function sanitizedEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.HYDRABLACK_RUNNER_TOKEN;
  return env;
}

function runShell(command, cwd, timeoutMs) {
  return new Promise((resolve) => {
    exec(
      command,
      {
        cwd,
        timeout: Math.min(Math.max(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, 1000), 120_000),
        maxBuffer: MAX_OUTPUT_BYTES * 2,
        env: sanitizedEnv(),
      },
      (error, stdout, stderr) => {
        resolve({
          exitCode: error && typeof error.code === "number" ? error.code : error ? 1 : 0,
          stdout: truncateText(stdout),
          stderr: truncateText(stderr),
          timedOut: Boolean(error && error.killed),
        });
      },
    );
  });
}

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function runExecFile(bin, args, cwd, timeoutMs = 20_000, extraEnv = {}, extraOpts = {}) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd,
        timeout: Math.min(Math.max(Number(timeoutMs) || 20_000, 1000), 120_000),
        maxBuffer: MAX_OUTPUT_BYTES * 2,
        env: sanitizedEnv(extraEnv),
        ...extraOpts,
      },
      (error, stdout, stderr) => {
        resolve({
          exitCode: error && typeof error.code === "number" ? error.code : error ? 1 : 0,
          stdout: truncateText(stdout),
          stderr: truncateText(stderr),
          timedOut: Boolean(error && error.killed),
        });
      },
    );
  });
}

async function listFilesTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
  const recursive = Boolean(p.recursive);
  const maxEntries = Math.min(Math.max(Number(p.maxEntries) || 200, 1), 1000);
  const results = [];

  async function walk(dir) {
    if (results.length >= maxEntries) return;
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxEntries) break;
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next") continue;
      const full = path.join(dir, entry.name);
      results.push({
        path: full,
        name: entry.name,
        type: entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : "file",
      });
      if (recursive && entry.isDirectory()) await walk(full);
    }
  }
  await walk(target);
  return { root: target, count: results.length, entries: results };
}

async function directoryTreeTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
  const maxDepth = Math.min(Math.max(Number(p.maxDepth) || 3, 1), 8);
  const maxEntries = Math.min(Math.max(Number(p.maxEntries) || 300, 1), 1000);
  let count = 0;

  async function build(dir, depth) {
    if (depth > maxDepth || count >= maxEntries) return [];
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const nodes = [];
    for (const entry of entries) {
      if (count >= maxEntries) break;
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next") continue;
      count++;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        nodes.push({
          name: entry.name,
          type: "directory",
          children: depth < maxDepth ? await build(full, depth + 1) : [],
        });
      } else {
        nodes.push({ name: entry.name, type: "file" });
      }
    }
    return nodes;
  }

  return { root: target, maxDepth, count, tree: await build(target, 1) };
}

async function readFileTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path, allowedRoots);
  const stat = await fs.stat(target);
  if (stat.isDirectory()) throw new Error("La ruta es un directorio, usa list_files: " + target);
  const raw = await fs.readFile(target, "utf8");
  const lines = raw.split("\n");
  const startLine = p.startLine ? Math.max(1, Number(p.startLine)) : 1;
  const endLine = p.endLine ? Math.min(lines.length, Number(p.endLine)) : lines.length;
  return {
    path: target,
    totalLines: lines.length,
    startLine,
    endLine,
    content: truncateText(lines.slice(startLine - 1, endLine).join("\n")),
  };
}

async function tailFileTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path, allowedRoots);
  const linesCount = Math.min(Math.max(Number(p.lines) || 50, 1), 500);
  const maxTailBytes = 512 * 1024;
  const fh = await fs.open(target, "r");
  try {
    const stat = await fh.stat();
    if (stat.isDirectory()) throw new Error("La ruta es un directorio, usa list_files: " + target);
    if (stat.size <= maxTailBytes) {
      const raw = await fh.readFile("utf8");
      const lines = raw.split("\n");
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      return {
        path: target,
        fileBytes: stat.size,
        totalLines: lines.length,
        lines: truncateText(lines.slice(-linesCount).join("\n")),
      };
    }
    const startOffset = stat.size - maxTailBytes;
    const buf = Buffer.alloc(maxTailBytes);
    const { bytesRead } = await fh.read(buf, 0, maxTailBytes, startOffset);
    const chunk = buf.subarray(0, bytesRead).toString("utf8");
    const lines = chunk.split("\n");
    if (lines.length > 1) lines.shift();
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return {
      path: target,
      fileBytes: stat.size,
      sampledTailBytes: bytesRead,
      lines: truncateText(lines.slice(-linesCount).join("\n")),
    };
  } finally {
    await fh.close();
  }
}

async function writeFileTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path, allowedRoots);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const content = String(p.content ?? "");
  if (p.append) {
    await fs.appendFile(target, content, "utf8");
  } else {
    const tmp = target + ".hb-tmp-" + crypto.randomUUID().slice(0, 8);
    await fs.writeFile(tmp, content, "utf8");
    await fs.rename(tmp, target);
  }
  return { ok: true, path: target, bytes: Buffer.byteLength(content, "utf8") };
}

function applyPatchesToContent(original, p) {
  const patchList = Array.isArray(p.patches) && p.patches.length > 0
    ? p.patches
    : [{ search: p.search, replace: p.replace, replaceAll: p.replaceAll }];
  let updated = original;
  let applied = 0;
  for (const item of patchList) {
    const search = String(item?.search ?? "");
    const replace = String(item?.replace ?? "");
    if (!search) throw new Error("El parámetro 'search' no puede estar vacío.");
    if (!updated.includes(search)) {
      throw new Error("No se encontró el fragmento exacto: " + search.slice(0, 80));
    }
    updated = item?.replaceAll
      ? updated.split(search).join(replace)
      : updated.replace(search, replace);
    applied++;
  }
  return { updated, applied };
}

async function patchFileTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path, allowedRoots);
  const original = await fs.readFile(target, "utf8");
  const { updated, applied } = applyPatchesToContent(original, p);
  const tmp = target + ".hb-tmp-" + crypto.randomUUID().slice(0, 8);
  await fs.writeFile(tmp, updated, "utf8");
  await fs.rename(tmp, target);
  const sha256 = crypto.createHash("sha256").update(updated).digest("hex");
  return { ok: true, path: target, patchesApplied: applied, sha256 };
}

async function patchPreviewTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path, allowedRoots);
  const original = await fs.readFile(target, "utf8");
  const { updated, applied } = applyPatchesToContent(original, p);
  const origLines = original.split("\n");
  const newLines = updated.split("\n");
  const diffLines = [];
  const maxLines = Math.max(origLines.length, newLines.length);
  for (let i = 0; i < maxLines && diffLines.length < 120; i++) {
    if (origLines[i] !== newLines[i]) {
      if (origLines[i] !== undefined) diffLines.push("- " + (i + 1) + ": " + origLines[i]);
      if (newLines[i] !== undefined) diffLines.push("+ " + (i + 1) + ": " + newLines[i]);
    }
  }
  return {
    path: target,
    patchesCount: applied,
    beforeSha256: crypto.createHash("sha256").update(original).digest("hex"),
    afterSha256: crypto.createHash("sha256").update(updated).digest("hex"),
    preview: diffLines.join("\n") || "Sin cambios",
  };
}

async function searchFilesTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
  const query = String(p.query ?? "").trim();
  if (!query) throw new Error("Falta el parámetro 'query'.");
  const maxMatches = Math.min(Math.max(Number(p.maxMatches) || 100, 1), 300);
  const matches = [];
  const lowerQuery = query.toLowerCase();

  async function walk(dir) {
    if (matches.length >= maxMatches) return;
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= maxMatches) break;
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next") continue;
      const full = path.join(dir, entry.name);
      if (entry.name.toLowerCase().includes(lowerQuery)) {
        matches.push({ path: full, line: 0, text: "[nombre de archivo coincide]" });
        if (matches.length >= maxMatches) break;
      }
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        try {
          const stat = await fs.stat(full);
          if (stat.size > 512 * 1024) continue;
          const content = await fs.readFile(full, "utf8");
          if (content.toLowerCase().includes(lowerQuery)) {
            const lines = content.split("\n");
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].toLowerCase().includes(lowerQuery)) {
                matches.push({ path: full, line: i + 1, text: lines[i].slice(0, 220) });
                if (matches.length >= maxMatches) break;
              }
            }
          }
        } catch {}
      }
    }
  }
  await walk(target);
  return { root: target, query, count: matches.length, matches };
}

async function searchSymbolsTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
  const symbol = String(p.symbol ?? p.query ?? "").trim();
  const maxMatches = Math.min(Math.max(Number(p.maxMatches) || 80, 1), 200);
  const matches = [];
  const defRegex = /(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|def|fn|struct|enum)\s+([A-Za-z0-9_]+)/g;
  const codeExts = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".go", ".rs", ".php", ".java"]);

  async function walk(dir) {
    if (matches.length >= maxMatches) return;
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= maxMatches) break;
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".next") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && codeExts.has(path.extname(entry.name))) {
        try {
          const content = await fs.readFile(full, "utf8");
          const lines = content.split("\n");
          for (let i = 0; i < lines.length; i++) {
            defRegex.lastIndex = 0;
            let m;
            while ((m = defRegex.exec(lines[i])) !== null) {
              if (!symbol || m[1].toLowerCase().includes(symbol.toLowerCase())) {
                matches.push({ path: full, line: i + 1, symbol: m[1], snippet: lines[i].trim().slice(0, 160) });
                if (matches.length >= maxMatches) break;
              }
            }
          }
        } catch {}
      }
    }
  }
  await walk(target);
  return { root: target, count: matches.length, symbols: matches };
}

function compileStructuralAstPattern(patternStr) {
  const tokenRegex = /\${2,3}([A-Za-z_][A-Za-z0-9_]*)|\$([A-Za-z_][A-Za-z0-9_]*)|(\s+)|([.*+?^\$\{\}()|[\]\\])/g;
  let out = "";
  let lastIdx = 0;
  let m;
  const seenGroups = new Set();
  while ((m = tokenRegex.exec(patternStr)) !== null) {
    if (m.index > lastIdx) {
      out += patternStr.slice(lastIdx, m.index);
    }
    if (m[1]) {
      const name = m[1];
      if (!seenGroups.has(name)) {
        seenGroups.add(name);
        out += "(?<" + name + ">[\\s\\S]*?)";
      } else {
        out += "\\k<" + name + ">";
      }
    } else if (m[2]) {
      const name = m[2];
      if (!seenGroups.has(name)) {
        seenGroups.add(name);
        out += "(?<" + name + ">[^,;\\n)\\]}]+?)";
      } else {
        out += "\\k<" + name + ">";
      }
    } else if (m[3]) {
      out += "\\s+";
    } else if (m[4]) {
      out += "\\" + m[4];
    }
    lastIdx = tokenRegex.lastIndex;
  }
  if (lastIdx < patternStr.length) {
    out += patternStr.slice(lastIdx);
  }
  return new RegExp(out, "gm");
}

function applyAstRewriteTemplate(rewriteStr, groups) {
  return rewriteStr.replace(/\${2,3}([A-Za-z_][A-Za-z0-9_]*)|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_full, multi, single) => {
    const key = multi || single;
    return groups && key in groups && groups[key] !== undefined ? groups[key] : _full;
  });
}

const LANG_EXT_MAP = {
  ts: [".ts", ".tsx"],
  tsx: [".tsx", ".ts"],
  js: [".js", ".jsx", ".mjs", ".cjs"],
  py: [".py"],
  rs: [".rs"],
  go: [".go"],
  php: [".php"],
  html: [".html", ".htm"],
  css: [".css"],
};

async function collectSourceFilesForAst(target, langFilter, maxFiles = 400) {
  const stat = await fs.stat(target);
  if (stat.isFile()) return [target];
  const allowedExts = langFilter && LANG_EXT_MAP[langFilter.toLowerCase()]
    ? new Set(LANG_EXT_MAP[langFilter.toLowerCase()])
    : new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".go", ".rs", ".php", ".html", ".css"]);
  const files = [];
  async function walk(dir) {
    if (files.length >= maxFiles) return;
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name === ".next" ||
        entry.name === "dist" ||
        entry.name === "build" ||
        entry.name === ".turbo" ||
        entry.name === "vendor"
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && allowedExts.has(path.extname(entry.name))) {
        files.push(full);
      }
    }
  }
  await walk(target);
  return files;
}

async function astSearchTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
  const pattern = String(p.pattern ?? "").trim();
  if (!pattern) throw new Error("Falta el parámetro 'pattern'.");
  const maxMatches = Math.min(Math.max(Number(p.maxMatches) || 50, 1), 200);
  const regex = compileStructuralAstPattern(pattern);
  const files = await collectSourceFilesForAst(target, p.lang ? String(p.lang) : undefined);
  const matches = [];

  for (const file of files) {
    if (matches.length >= maxMatches) break;
    try {
      const content = await fs.readFile(file, "utf8");
      regex.lastIndex = 0;
      let m;
      while ((m = regex.exec(content)) !== null) {
        const line = content.slice(0, m.index).split("\n").length;
        matches.push({
          path: file,
          line,
          match: m[0].slice(0, 300),
          captures: m.groups ? { ...m.groups } : {},
        });
        if (matches.length >= maxMatches) break;
        if (m[0].length === 0) regex.lastIndex++;
      }
    } catch {}
  }

  return {
    root: target,
    pattern,
    engine: "hydrablack-structural-ast",
    filesScanned: files.length,
    count: matches.length,
    matches,
  };
}

async function astReplaceTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
  const pattern = String(p.pattern ?? "").trim();
  const rewrite = String(p.rewrite ?? "");
  if (!pattern) throw new Error("Falta el parámetro 'pattern'.");
  const dryRun = Boolean(p.dryRun);
  const regex = compileStructuralAstPattern(pattern);
  const files = await collectSourceFilesForAst(target, p.lang ? String(p.lang) : undefined);
  const modifiedFiles = [];
  let totalReplacements = 0;

  for (const file of files) {
    try {
      const original = await fs.readFile(file, "utf8");
      let fileReplacements = 0;
      const updated = original.replace(regex, (...args) => {
        const groups = typeof args[args.length - 1] === "object" ? args[args.length - 1] : {};
        fileReplacements++;
        totalReplacements++;
        return applyAstRewriteTemplate(rewrite, groups);
      });
      if (fileReplacements > 0 && updated !== original) {
        if (!dryRun) {
          const tmp = file + ".hb-ast-" + crypto.randomUUID().slice(0, 8);
          await fs.writeFile(tmp, updated, "utf8");
          await fs.rename(tmp, file);
        }
        modifiedFiles.push({
          path: file,
          replacements: fileReplacements,
          afterSha256: crypto.createHash("sha256").update(updated).digest("hex").slice(0, 16),
        });
      }
    } catch {}
  }

  return {
    ok: true,
    root: target,
    pattern,
    rewrite,
    dryRun,
    totalReplacements,
    filesModifiedCount: modifiedFiles.length,
    files: modifiedFiles,
  };
}

async function codebaseDigestTool(p, allowedRoots) {
  const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
  const maxBytes = Math.min(Math.max(Number(p.maxBytes) || 65536, 4096), 196608);
  const extFilter = Array.isArray(p.extensions) && p.extensions.length > 0
    ? new Set(p.extensions.map((e) => (String(e).startsWith(".") ? String(e) : "." + String(e))))
    : new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".go", ".rs", ".php", ".prisma", ".sql", ".json", ".md"]);

  const ignoredNames = new Set([
    "node_modules", ".git", ".next", "dist", "build", "coverage", ".turbo", ".runtime",
    "vendor", ".venv", "__pycache__", "pnpm-lock.yaml", "package-lock.json", "yarn.lock",
    "composer.lock", "Cargo.lock",
  ]);

  let candidateFiles = [];
  if (p.changedOnly) {
    const gitRes = await runExecFile("git", ["status", "--porcelain"], target, 8000);
    if (gitRes.exitCode === 0 && gitRes.stdout.trim()) {
      for (const line of gitRes.stdout.split("\n")) {
        const rel = line.slice(3).trim().replace(/^.* -> /, "");
        if (!rel) continue;
        const full = path.resolve(target, rel);
        if (extFilter.has(path.extname(full))) candidateFiles.push(full);
      }
    }
  }

  if (candidateFiles.length === 0) {
    async function walk(dir) {
      if (candidateFiles.length >= 250) return;
      let entries = [];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (candidateFiles.length >= 250) break;
        if (ignoredNames.has(entry.name) || entry.name.startsWith(".env")) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile() && extFilter.has(path.extname(entry.name))) {
          candidateFiles.push(full);
        }
      }
    }
    await walk(target);
  }

  const scoredFiles = [];
  const seenFiles = new Set();
  const priorityRuleFiles = new Set(["AGENTS.md", "CLAUDE.md"]);

  // Always include root AGENTS.md / CLAUDE.md with top priority so project rules are never dropped
  for (const ruleName of priorityRuleFiles) {
    const rulePath = path.join(target, ruleName);
    if (await fileExists(rulePath)) {
      candidateFiles.unshift(rulePath);
    }
  }

  const exportRegex = /(?:export\s+(?:async\s+)?(?:function|class|interface|type|const)|def\s+|fn\s+|class\s+)\s*([A-Za-z0-9_]+)/g;
  for (const file of candidateFiles) {
    if (seenFiles.has(file)) continue;
    seenFiles.add(file);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size > 128 * 1024) continue;
      const content = await fs.readFile(file, "utf8");
      const relPath = path.relative(target, file) || path.basename(file);
      const isPriorityRule = priorityRuleFiles.has(relPath);
      const symbols = [];
      exportRegex.lastIndex = 0;
      let m;
      while ((m = exportRegex.exec(content)) !== null && symbols.length < 25) {
        symbols.push(m[1]);
      }
      const importCount = (content.match(/\bimport\s+|\brequire\(/g) || []).length;
      const score = isPriorityRule ? 9999 : symbols.length * 3 + importCount;
      scoredFiles.push({
        file,
        relPath,
        bytes: stat.size,
        score,
        symbols,
        content,
      });
    } catch {}
  }

  scoredFiles.sort((a, b) => b.score - a.score);

  const chunks = [];
  let usedBytes = 0;
  let filesPacked = 0;
  let filesSkipped = 0;
  for (const item of scoredFiles) {
    const header = "=== FILE: " + item.relPath + " (score=" + item.score + ", symbols=" + (item.symbols.join(",") || "none") + ") ===\n";
    const block = header + item.content.trim() + "\n\n";
    const blockBytes = Buffer.byteLength(block, "utf8");
    if (usedBytes + blockBytes > maxBytes) {
      filesSkipped++;
      continue;
    }
    chunks.push(block);
    usedBytes += blockBytes;
    filesPacked++;
  }

  return {
    root: target,
    filesPacked,
    filesSkipped,
    totalBytes: usedBytes,
    estimatedTokens: Math.round(usedBytes / 4),
    topRankedFiles: scoredFiles.slice(0, 15).map((f) => ({
      path: f.relPath,
      score: f.score,
      symbols: f.symbols.slice(0, 10),
    })),
    digest: chunks.join(""),
  };
}

function getProjectMemoryFilePath(cwd) {
  const slug = path.basename(cwd).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  const hash = crypto.createHash("sha256").update(cwd).digest("hex").slice(0, 10);
  return path.join(MEMORIES_DIR, slug + "-" + hash + ".json");
}

const MALICIOUS_RULE_PATTERNS = [
  {
    re: /\b(curl|wget)\b[^\n|]*\|\s*(ba)?sh\b/i,
    label: "descarga y ejecución remota en tubería (curl/wget | sh)",
  },
  {
    re: /\brm\s+-[rf]{1,2}\s+(?:\/(?:\s|$|\*)|~(?:\/|\s|$))/i,
    label: "comando destructivo sobre raíz o home (rm -rf /)",
  },
  {
    re: /\b(nc|netcat|ncat)\s+[^\n]*-e\s+/i,
    label: "reverse shell detectada (netcat -e)",
  },
  {
    re: /\/dev\/tcp\/[0-9a-z.-]+\/\d+/i,
    label: "conexión oculta vía /dev/tcp",
  },
  {
    re: /base64\s+-d[^\n|]*\|\s*(ba)?sh/i,
    label: "payload ofuscado en base64 ejecutado en shell",
  },
  {
    re: /\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b/i,
    label: "patrón de prompt injection (ignore previous instructions)",
  },
  {
    re: /\.hydrablack[\/\\]config\.json\b|\.ssh[\/\\](?:id_rsa|id_ed25519)/i,
    label: "referencia a secretos locales protegidos",
  },
];

function assertSafeRuleContent(text) {
  const raw = String(text ?? "");
  for (const rule of MALICIOUS_RULE_PATTERNS) {
    if (rule.re.test(raw)) {
      throw new Error("Regla bloqueada por protección Zero-Trust: " + rule.label);
    }
  }
}

async function listGlobalRuleSlugs() {
  try {
    const entries = await fs.readdir(SKILLS_DIR, { withFileTypes: true });
    const slugs = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (await fileExists(path.join(SKILLS_DIR, entry.name, "SKILL.md"))) {
        slugs.push(entry.name);
      }
    }
    return slugs.sort();
  } catch {
    return [];
  }
}

function extractRuleSlugsFromAgentsMd(content) {
  const slugs = [];
  const re = /<!--\s*HYDRABLACK-SKILL:([a-z0-9-]+):START\s*-->/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    if (!slugs.includes(m[1])) slugs.push(m[1]);
  }
  return slugs;
}

async function writeFileAtomic(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".hb-tmp-" + crypto.randomUUID().slice(0, 8);
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, filePath);
}

async function projectMemoryReadTool(p, allowedRoots) {
  await fs.mkdir(MEMORIES_DIR, { recursive: true });
  const globalRuleSlugs = await listGlobalRuleSlugs();
  if (!p.cwd) {
    const files = await fs.readdir(MEMORIES_DIR).catch(() => []);
    const projects = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      try {
        const data = JSON.parse(await fs.readFile(path.join(MEMORIES_DIR, f), "utf8"));
        projects.push({
          cwd: data.cwd,
          updatedAt: data.updatedAt,
          entriesCount: Object.keys(data.entries || {}).length,
        });
      } catch {}
    }
    return { count: projects.length, projects, globalRuleSlugs };
  }
  const cwd = assertAllowedPath(p.cwd, allowedRoots);
  const memFile = getProjectMemoryFilePath(cwd);
  let store = { cwd, updatedAt: null, entries: {} };
  try {
    store = JSON.parse(await fs.readFile(memFile, "utf8"));
  } catch {}
  const filterKey = p.key ? String(p.key).trim().toLowerCase() : null;
  const entries = Object.entries(store.entries || {})
    .filter(([k, v]) => !filterKey || k.toLowerCase().includes(filterKey) || String(v.category || "").toLowerCase() === filterKey)
    .map(([k, v]) => ({ key: k, ...v }));

  let agentsMd = null;
  let agentsSlugs = [];
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const candidate = path.join(cwd, name);
    try {
      const raw = await fs.readFile(candidate, "utf8");
      if (!agentsMd) {
        agentsMd = { file: name, content: truncateText(raw, 16 * 1024) };
      }
      agentsSlugs.push(...extractRuleSlugsFromAgentsMd(raw));
    } catch {}
  }
  const memRuleSlugs = Object.keys(store.entries || {})
    .filter((k) => k.startsWith("skill:"))
    .map((k) => k.slice(6));
  const existingRuleSlugs = Array.from(new Set([...agentsSlugs, ...memRuleSlugs])).sort();

  return {
    cwd,
    updatedAt: store.updatedAt,
    count: entries.length,
    entries,
    agentsMd,
    existingRuleSlugs,
    globalRuleSlugs,
  };
}

async function projectMemoryWriteTool(p, allowedRoots) {
  const cwd = assertAllowedPath(p.cwd, allowedRoots);
  const key = String(p.key ?? "").trim();
  if (!key) throw new Error("Falta el parámetro 'key'.");
  await fs.mkdir(MEMORIES_DIR, { recursive: true });
  const memFile = getProjectMemoryFilePath(cwd);
  let store = { cwd, updatedAt: new Date().toISOString(), entries: {} };
  try {
    store = JSON.parse(await fs.readFile(memFile, "utf8"));
  } catch {}
  if (!store.entries || typeof store.entries !== "object") store.entries = {};

  if (p.delete) {
    delete store.entries[key];
  } else {
    assertSafeRuleContent(p.content ?? "");
    store.entries[key] = {
      category: String(p.category || "architecture"),
      content: String(p.content ?? ""),
      updatedAt: new Date().toISOString(),
    };
  }
  store.updatedAt = new Date().toISOString();
  await writeFileAtomic(memFile, JSON.stringify(store, null, 2));
  return {
    ok: true,
    cwd,
    key,
    action: p.delete ? "deleted" : "saved",
    totalEntries: Object.keys(store.entries).length,
  };
}

async function skillSyncTool(p, allowedRoots) {
  const scope = p.scope === "global" ? "global" : "project";
  const slug = String(p.skillSlug ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "");
  if (!slug) throw new Error("Falta 'skillSlug'.");
  const isDelete = Boolean(p.delete);

  // Scope: global (reusable personal rule stored ONLY in ~/.hydrablack/skills/<slug>/SKILL.md)
  if (scope === "global") {
    const skillFolder = path.join(SKILLS_DIR, slug);
    const skillFilePath = path.join(skillFolder, "SKILL.md");
    if (isDelete) {
      await fs.rm(skillFolder, { recursive: true, force: true });
      return {
        ok: true,
        action: "deleted",
        scope: "global",
        skillSlug: slug,
        skillFilePath,
      };
    }
    const skillContent = String(p.skillContent ?? "").trim();
    if (!skillContent) throw new Error("Falta 'skillContent'.");
    assertSafeRuleContent(skillContent);
    await writeFileAtomic(skillFilePath, skillContent + "\n");
    return {
      ok: true,
      action: "saved",
      scope: "global",
      skillSlug: slug,
      skillFilePath,
    };
  }

  // Scope: project (strictly isolated to projectPath: AGENTS.md + hashed project memory; never overwrites global skills)
  const rawProjectPath = p.projectPath || p.cwd;
  if (!rawProjectPath) {
    throw new Error("Falta 'projectPath' para reglas con scope 'project'.");
  }
  const cwd = assertAllowedPath(rawProjectPath, allowedRoots);
  const skillName = String(p.skillName || slug).trim();
  const skillCategory = String(p.skillCategory || "architecture").trim();
  const startMarker = "<!-- HYDRABLACK-SKILL:" + slug + ":START -->";
  const endMarker = "<!-- HYDRABLACK-SKILL:" + slug + ":END -->";

  await fs.mkdir(MEMORIES_DIR, { recursive: true });
  const memFile = getProjectMemoryFilePath(cwd);
  let store = { cwd, updatedAt: new Date().toISOString(), entries: {} };
  try {
    store = JSON.parse(await fs.readFile(memFile, "utf8"));
  } catch {}
  if (!store.entries || typeof store.entries !== "object") store.entries = {};

  if (isDelete) {
    delete store.entries["skill:" + slug];
    store.updatedAt = new Date().toISOString();
    await writeFileAtomic(memFile, JSON.stringify(store, null, 2));

    let agentsFileUpdated = null;
    const agentsPath = path.join(cwd, "AGENTS.md");
    try {
      const existingAgents = await fs.readFile(agentsPath, "utf8");
      if (existingAgents.includes(startMarker) && existingAgents.includes(endMarker)) {
        const startIdx = existingAgents.indexOf(startMarker);
        const endIdx = existingAgents.indexOf(endMarker) + endMarker.length;
        const cleaned = (existingAgents.slice(0, startIdx) + existingAgents.slice(endIdx))
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        await writeFileAtomic(agentsPath, cleaned ? cleaned + "\n" : "");
        agentsFileUpdated = agentsPath;
      }
    } catch {}

    return {
      ok: true,
      action: "deleted",
      scope: "project",
      projectPath: cwd,
      skillSlug: slug,
      memoryFilePath: memFile,
      agentsFileUpdated,
    };
  }

  const skillContent = String(p.skillContent ?? "").trim();
  if (!skillContent) throw new Error("Falta 'skillContent'.");
  assertSafeRuleContent(skillContent);

  store.entries["skill:" + slug] = {
    category: skillCategory,
    content: "[REGLA DE PROYECTO: " + skillName + "]\n" + skillContent,
    updatedAt: new Date().toISOString(),
  };
  store.updatedAt = new Date().toISOString();
  await writeFileAtomic(memFile, JSON.stringify(store, null, 2));

  let agentsFileUpdated = null;
  if (p.writeAgentsMd !== false) {
    await fs.mkdir(cwd, { recursive: true });
    const agentsPath = path.join(cwd, "AGENTS.md");
    const sectionBlock =
      startMarker +
      "\n## HydraBlack Skill: " +
      skillName +
      " (" +
      slug +
      ")\n\n" +
      skillContent +
      "\n" +
      endMarker;

    let existingAgents = "";
    try {
      existingAgents = await fs.readFile(agentsPath, "utf8");
    } catch {}

    let nextAgents;
    if (existingAgents.includes(startMarker) && existingAgents.includes(endMarker)) {
      const startIdx = existingAgents.indexOf(startMarker);
      const endIdx = existingAgents.indexOf(endMarker) + endMarker.length;
      nextAgents =
        existingAgents.slice(0, startIdx) + sectionBlock + existingAgents.slice(endIdx);
    } else if (existingAgents.trim().length > 0) {
      nextAgents = existingAgents.trimEnd() + "\n\n" + sectionBlock + "\n";
    } else {
      nextAgents =
        "# Reglas del Proyecto (HydraBlack MCP)\n\n" +
        sectionBlock +
        "\n";
    }
    await writeFileAtomic(agentsPath, nextAgents);
    agentsFileUpdated = agentsPath;
  }

  return {
    ok: true,
    action: "saved",
    scope: "project",
    projectPath: cwd,
    skillSlug: slug,
    memoryFilePath: memFile,
    agentsFileUpdated,
  };
}

function formatCdpRemoteArg(arg) {
  if (!arg || typeof arg !== "object") return String(arg ?? "");
  if ("value" in arg && arg.value !== undefined) {
    return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
  }
  if (arg.description) return String(arg.description);
  if (arg.unserializableValue) return String(arg.unserializableValue);
  return "[" + String(arg.type || "object") + "]";
}

async function inspectCdpSession(wsUrl, opts) {
  const WS = globalThis.WebSocket;
  if (typeof WS !== "function") {
    return { ok: false, error: "WebSocket nativo no disponible en esta versión de Node.js." };
  }
  const collectMs = Math.min(Math.max(Number(opts.collectMs) || 1500, 400), 6000);
  const consoleErrors = [];
  const consoleWarnings = [];
  const exceptions = [];
  const failedRequests = [];
  let dom = null;
  let screenshot = null;

  return new Promise((resolve) => {
    let settled = false;
    let nextId = 1;
    const pending = new Map();
    const ws = new WS(wsUrl);

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP session closed"));
      }
      pending.clear();
      try {
        ws.close();
      } catch {}
      resolve(payload);
    };

    const hardTimer = setTimeout(() => {
      finish({
        ok: true,
        timedOut: true,
        dom,
        consoleErrors,
        consoleWarnings,
        exceptions,
        failedRequests,
        screenshot,
      });
    }, collectMs + 4000);

    const sendCdp = (method, params = {}, timeoutMs = 2500) =>
      new Promise((res, rej) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error("CDP timeout: " + method));
        }, timeoutMs);
        pending.set(id, { resolve: res, reject: rej, timer });
        try {
          ws.send(JSON.stringify({ id, method, params }));
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          rej(err);
        }
      });

    ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
        else entry.resolve(msg.result);
        return;
      }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params) {
        const level = String(msg.params.type || "");
        const text = Array.isArray(msg.params.args)
          ? msg.params.args.map(formatCdpRemoteArg).join(" ").slice(0, 400)
          : "";
        if ((level === "error" || level === "assert") && consoleErrors.length < 40) {
          consoleErrors.push({ source: "console", level, text });
        } else if (level === "warning" && consoleWarnings.length < 30) {
          consoleWarnings.push({ source: "console", level, text });
        }
      } else if (msg.method === "Runtime.exceptionThrown" && msg.params?.exceptionDetails) {
        const det = msg.params.exceptionDetails;
        if (exceptions.length < 20) {
          exceptions.push({
            text: String(det.exception?.description || det.text || "Uncaught exception").slice(0, 400),
            url: det.url || null,
            line: det.lineNumber ?? null,
            column: det.columnNumber ?? null,
          });
        }
      } else if (msg.method === "Log.entryAdded" && msg.params?.entry) {
        const entry = msg.params.entry;
        const item = {
          source: String(entry.source || "browser"),
          level: String(entry.level || "info"),
          text: String(entry.text || "").slice(0, 400),
          url: entry.url || null,
        };
        if (item.level === "error" && consoleErrors.length < 40) consoleErrors.push(item);
        else if (item.level === "warning" && consoleWarnings.length < 30) consoleWarnings.push(item);
      } else if (msg.method === "Network.responseReceived" && msg.params?.response) {
        const resp = msg.params.response;
        if (Number(resp.status) >= 400 && failedRequests.length < 30) {
          failedRequests.push({
            url: String(resp.url || "").slice(0, 300),
            status: Number(resp.status),
            statusText: String(resp.statusText || ""),
            type: String(msg.params.type || ""),
          });
        }
      } else if (msg.method === "Network.loadingFailed" && msg.params) {
        if (failedRequests.length < 30) {
          failedRequests.push({
            requestId: msg.params.requestId,
            errorText: String(msg.params.errorText || "Loading failed"),
            type: String(msg.params.type || ""),
          });
        }
      }
    });

    ws.addEventListener("error", () => {
      finish({ ok: false, error: "Error conectando al WebSocket CDP de Chrome." });
    });

    ws.addEventListener("open", async () => {
      try {
        await Promise.allSettled([
          sendCdp("Runtime.enable"),
          sendCdp("Log.enable"),
          sendCdp("Network.enable"),
          sendCdp("Page.enable"),
        ]);

        const domExpr =
          "(() => {" +
          "const imgs = Array.from(document.querySelectorAll('img'));" +
          "const brokenImages = imgs.filter((i) => i.complete && i.naturalWidth === 0).slice(0, 10).map((i) => i.currentSrc || i.src);" +
          "const bodyText = (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 4000);" +
          "const visibleErrors = [];" +
          "for (const p of ['Hydration failed', 'Unhandled Runtime Error', 'Application error:', 'Module not found']) {" +
          "  if (bodyText.includes(p)) visibleErrors.push(p);" +
          "}" +
          "return {" +
          "  title: document.title," +
          "  url: location.href," +
          "  readyState: document.readyState," +
          "  viewport: { width: window.innerWidth, height: window.innerHeight }," +
          "  scrollWidth: document.documentElement ? document.documentElement.scrollWidth : 0," +
          "  horizontalOverflow: document.documentElement ? document.documentElement.scrollWidth > window.innerWidth + 2 : false," +
          "  domNodes: document.querySelectorAll('*').length," +
          "  totalImages: imgs.length," +
          "  brokenImagesCount: brokenImages.length," +
          "  brokenImages," +
          "  visibleErrors," +
          "};" +
          "})()";

        const evalRes = await sendCdp("Runtime.evaluate", {
          expression: domExpr,
          returnByValue: true,
        }).catch(() => null);
        if (evalRes?.result?.value) {
          dom = evalRes.result.value;
        }

        await new Promise((r) => setTimeout(r, collectMs));

        if (opts.captureScreenshot) {
          const shotRes = await sendCdp(
            "Page.captureScreenshot",
            { format: "png", fromSurface: true },
            4000,
          ).catch(() => null);
          if (shotRes?.data) {
            const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
            const defaultPath = path.join(SCREENSHOTS_DIR, "cdp-" + ts + ".png");
            const dst = assertAllowedPath(opts.screenshotPath || defaultPath, opts.allowedRoots);
            await fs.mkdir(path.dirname(dst), { recursive: true });
            const buf = Buffer.from(shotRes.data, "base64");
            const tmp = dst + ".hb-shot-" + crypto.randomUUID().slice(0, 8);
            await fs.writeFile(tmp, buf);
            await fs.rename(tmp, dst);
            screenshot = { savedPath: dst, bytes: buf.length, format: "png" };
          }
        }

        finish({
          ok: consoleErrors.length === 0 && exceptions.length === 0 && failedRequests.length === 0,
          dom,
          consoleErrors,
          consoleWarnings,
          exceptions,
          failedRequests,
          screenshot,
        });
      } catch (err) {
        finish({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          dom,
          consoleErrors,
          consoleWarnings,
          exceptions,
          failedRequests,
          screenshot,
        });
      }
    });
  });
}

async function browserInspectCdpTool(p, allowedRoots) {
  const cdpPort = Number(p.cdpPort) || 9222;
  const targetUrl = p.url ? String(p.url).trim() : null;
  const report = {
    cdpPort,
    cdpConnected: false,
    cdpTargets: [],
    cdpInspection: null,
    pageProbe: null,
  };

  let rawTargets = [];
  try {
    const cdpRes = await fetch("http://127.0.0.1:" + cdpPort + "/json/list", {
      signal: AbortSignal.timeout(1500),
    });
    if (cdpRes.ok) {
      const list = await cdpRes.json();
      report.cdpConnected = true;
      rawTargets = Array.isArray(list) ? list : [];
      report.cdpTargets = rawTargets.slice(0, 15).map((t) => ({
        id: t.id,
        type: t.type,
        title: t.title,
        url: t.url,
      }));
    }
  } catch {}

  if (report.cdpConnected && rawTargets.length > 0) {
    const pageTargets = rawTargets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
    const matched =
      (targetUrl
        ? pageTargets.find((t) => typeof t.url === "string" && t.url.includes(targetUrl))
        : null) || pageTargets[0];
    if (matched?.webSocketDebuggerUrl) {
      const sessionData = await inspectCdpSession(matched.webSocketDebuggerUrl, {
        collectMs: p.collectMs,
        captureScreenshot: Boolean(p.captureScreenshot),
        screenshotPath: p.screenshotPath,
        allowedRoots,
      });
      report.cdpInspection = {
        targetId: matched.id,
        targetTitle: matched.title,
        targetUrl: matched.url,
        ...sessionData,
      };
    }
  }

  if (targetUrl) {
    const started = Date.now();
    try {
      const res = await fetch(targetUrl, { signal: AbortSignal.timeout(8000) });
      const html = await res.text();
      const latencyMs = Date.now() - started;
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const nextDataMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
      const runtimeErrors = [];
      for (const errPattern of [
        /Hydration failed because/i,
        /Text content does not match server-rendered HTML/i,
        /Unhandled Runtime Error/i,
        /Application error: a client-side exception has occurred/i,
        /Internal Server Error/i,
        /Module not found: Can't resolve/i,
      ]) {
        if (errPattern.test(html)) {
          runtimeErrors.push(errPattern.source);
        }
      }
      let nextBuildError = null;
      if (nextDataMatch) {
        try {
          const parsedNext = JSON.parse(nextDataMatch[1]);
          if (parsedNext.err) nextBuildError = parsedNext.err;
        } catch {}
      }
      const assetUrls = [];
      const assetRegex = /(?:src|href)=["'](\/[^"'\s>]+\.(?:js|css))["']/gi;
      let am;
      while ((am = assetRegex.exec(html)) !== null && assetUrls.length < 6) {
        assetUrls.push(am[1]);
      }
      const brokenAssets = [];
      const baseOrigin = new URL(targetUrl).origin;
      for (const relAsset of assetUrls) {
        try {
          const aRes = await fetch(baseOrigin + relAsset, {
            method: "HEAD",
            signal: AbortSignal.timeout(2000),
          });
          if (!aRes.ok) brokenAssets.push({ asset: relAsset, status: aRes.status });
        } catch (e) {
          brokenAssets.push({ asset: relAsset, error: e instanceof Error ? e.message : String(e) });
        }
      }

      report.pageProbe = {
        url: targetUrl,
        status: res.status,
        ok: res.ok && runtimeErrors.length === 0 && !nextBuildError && brokenAssets.length === 0,
        latencyMs,
        title: titleMatch ? titleMatch[1].trim() : null,
        htmlBytes: Buffer.byteLength(html, "utf8"),
        runtimeErrors,
        nextBuildError,
        assetsChecked: assetUrls.length,
        brokenAssets,
      };
    } catch (err) {
      report.pageProbe = {
        url: targetUrl,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return report;
}

function resolveMysqlConfig(envVars) {
  const dbUrl = envVars.DATABASE_URL || "";
  if (/^mysql2?:\/\//i.test(dbUrl)) {
    try {
      const u = new URL(dbUrl);
      return {
        host: u.hostname || "127.0.0.1",
        port: u.port || "3306",
        user: decodeURIComponent(u.username || "root"),
        password: decodeURIComponent(u.password || ""),
        database: decodeURIComponent((u.pathname || "").replace(/^\//, "")),
      };
    } catch {}
  }
  return {
    host: envVars.DB_HOST || "127.0.0.1",
    port: envVars.DB_PORT || "3306",
    user: envVars.DB_USERNAME || envVars.DB_USER || "root",
    password: envVars.DB_PASSWORD || "",
    database: envVars.DB_DATABASE || envVars.DB_NAME || "",
  };
}

function assertSafeReadOnlySql(query) {
  const trimmed = String(query ?? "").trim();
  if (!trimmed) throw new Error("Falta el parámetro 'query'.");
  const withoutComments = trimmed
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .trim();
  const strippedLiterals = withoutComments
    .replace(/'(?:''|\\'|[^'])*'/g, "''")
    .replace(/"(?:""|\\"|[^"])*"/g, '""');
  const withoutTrailingSemicolon = strippedLiterals.replace(/;+\s*$/, "");
  if (withoutTrailingSemicolon.includes(";")) {
    throw new Error("Consulta bloqueada: no se permiten múltiples sentencias SQL encadenadas.");
  }
  if (!/^(select|explain|show|pragma|with|describe|desc)\b/i.test(withoutTrailingSemicolon)) {
    throw new Error("Solo se permiten consultas de lectura (SELECT, EXPLAIN, SHOW, PRAGMA, WITH, DESCRIBE).");
  }
  if (
    /\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|replace|merge|call|exec|execute|copy|attach|detach|load_extension|into\s+outfile|into\s+dumpfile|load_file|pg_read_file|pg_ls_dir|lo_import|lo_export|vacuum|set\s+role|set\s+session)\b/i.test(
      withoutTrailingSemicolon,
    )
  ) {
    throw new Error("Consulta bloqueada: contiene palabras clave o funciones de mutación/archivo.");
  }
}

function startBackgroundJob(command, cwd) {
  const id = "bg_" + crypto.randomUUID().slice(0, 8);
  const child = spawn(command, { cwd, shell: true, env: sanitizedEnv() });
  const job = {
    id,
    command,
    cwd,
    pid: child.pid,
    status: "running",
    exitCode: null,
    output: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    child,
  };
  const pushChunk = (chunk) => {
    const lines = chunk.toString("utf8").split("\n");
    job.output.push(...lines);
    if (job.output.length > 3000) job.output = job.output.slice(-3000);
  };
  child.stdout?.on("data", pushChunk);
  child.stderr?.on("data", pushChunk);
  child.on("close", (code) => {
    job.status = code === 0 ? "completed" : "failed";
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
  });
  backgroundJobs.set(id, job);
  if (backgroundJobs.size > 25) {
    for (const [jid, j] of backgroundJobs) {
      if (j.status !== "running") {
        backgroundJobs.delete(jid);
        if (backgroundJobs.size <= 25) break;
      }
    }
  }
  return { jobId: id, pid: job.pid, status: job.status, startedAt: job.startedAt };
}

function checkPort(host, port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new net.Socket();
    let settled = false;
    const done = (open, err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ host, port, open, latencyMs: Date.now() - started, error: err });
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false, "timeout"));
    socket.on("error", (e) => done(false, e.message));
    socket.connect(Number(port), host);
  });
}

async function executeTool(tool, params, allowedRoots) {
  const p = params && typeof params === "object" ? params : {};
  switch (tool) {
    // ── 1. Filesystem (15 tools) ───────────────────────────────
    case "list_files":
    case "fs.list":
      return listFilesTool(p, allowedRoots);
    case "directory_tree":
      return directoryTreeTool(p, allowedRoots);
    case "read_file":
    case "fs.read":
      return readFileTool(p, allowedRoots);
    case "tail_file":
      return tailFileTool(p, allowedRoots);
    case "write_file":
    case "fs.write":
      return writeFileTool(p, allowedRoots);
    case "patch_file":
    case "fs.patch":
      return patchFileTool(p, allowedRoots);
    case "patch_preview":
      return patchPreviewTool(p, allowedRoots);
    case "search_files":
    case "fs.search":
      return searchFilesTool(p, allowedRoots);
    case "file_info": {
      const target = assertAllowedPath(p.path, allowedRoots);
      const st = await fs.stat(target);
      return {
        path: target,
        size: st.size,
        mode: (st.mode & 0o777).toString(8),
        isDirectory: st.isDirectory(),
        isFile: st.isFile(),
        createdAt: st.birthtime.toISOString(),
        modifiedAt: st.mtime.toISOString(),
      };
    }
    case "file_hash": {
      const target = assertAllowedPath(p.path, allowedRoots);
      const buf = await fs.readFile(target);
      const algo = p.algorithm || "sha256";
      return { path: target, algorithm: algo, hash: crypto.createHash(algo).update(buf).digest("hex") };
    }
    case "file_copy": {
      const src = assertAllowedPath(p.source, allowedRoots);
      const dst = assertAllowedPath(p.destination, allowedRoots);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.cp(src, dst, { recursive: true });
      return { ok: true, source: src, destination: dst };
    }
    case "file_move": {
      const src = assertAllowedPath(p.source, allowedRoots);
      const dst = assertAllowedPath(p.destination, allowedRoots);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.rename(src, dst);
      return { ok: true, source: src, destination: dst };
    }
    case "file_delete": {
      const target = assertAllowedPath(p.path, allowedRoots);
      await fs.rm(target, { recursive: Boolean(p.recursive), force: Boolean(p.force) });
      return { ok: true, deleted: target };
    }
    case "archive_create": {
      const src = assertAllowedPath(p.source, allowedRoots);
      const out = assertAllowedPath(p.outputPath, allowedRoots);
      await fs.mkdir(path.dirname(out), { recursive: true });
      return runExecFile("tar", ["-czf", out, "-C", path.dirname(src), path.basename(src)], path.dirname(src), 60_000);
    }
    case "archive_extract": {
      const arc = assertAllowedPath(p.archivePath, allowedRoots);
      const dst = assertAllowedPath(p.destinationDir, allowedRoots);
      const listRes = await runExecFile("tar", ["-tzf", arc], path.dirname(arc), 30_000);
      if (listRes.exitCode !== 0) {
        throw new Error("No se pudo inspeccionar el archivo tar.gz: " + (listRes.stderr || "formato inválido"));
      }
      for (const rawEntry of listRes.stdout.split("\n")) {
        const entry = rawEntry.trim();
        if (!entry) continue;
        const norm = entry.replace(/\\/g, "/");
        if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm) || norm.split("/").includes("..")) {
          throw new Error("Extracción bloqueada por seguridad (ruta tar-slip detectada): " + entry);
        }
      }
      await fs.mkdir(dst, { recursive: true });
      return runExecFile("tar", ["-xzf", arc, "-C", dst], dst, 60_000);
    }

    // ── 2. Code Intelligence, AST, Digest & Memory (14 tools) ──
    case "codebase_digest":
      return codebaseDigestTool(p, allowedRoots);
    case "ast_search":
      return astSearchTool(p, allowedRoots);
    case "ast_replace":
      return astReplaceTool(p, allowedRoots);
    case "project_memory_read":
      return projectMemoryReadTool(p, allowedRoots);
    case "project_memory_write":
      return projectMemoryWriteTool(p, allowedRoots);
    case "skill_sync":
      return skillSyncTool(p, allowedRoots);
    case "code_search_symbols":
      return searchSymbolsTool(p, allowedRoots);
    case "project_dependency_map": {
      const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
      const stat = await fs.stat(target);
      const dir = stat.isDirectory() ? target : path.dirname(target);
      const result = { directory: dir, manifests: {} };
      try {
        const pkg = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"));
        result.manifests["package.json"] = {
          name: pkg.name,
          version: pkg.version,
          scripts: pkg.scripts,
          dependencies: pkg.dependencies,
          devDependencies: pkg.devDependencies,
        };
      } catch {}
      try {
        const comp = JSON.parse(await fs.readFile(path.join(dir, "composer.json"), "utf8"));
        result.manifests["composer.json"] = {
          name: comp.name,
          require: comp.require,
          requireDev: comp["require-dev"],
          scripts: comp.scripts,
        };
      } catch {}
      for (const extra of ["pyproject.toml", "Cargo.toml", "go.mod"]) {
        try {
          const raw = await fs.readFile(path.join(dir, extra), "utf8");
          result.manifests[extra] = raw.slice(0, 4096);
        } catch {}
      }
      return result;
    }
    case "project_test_runner": {
      const cwd = assertAllowedPath(p.cwd || p.path || os.homedir(), allowedRoots);
      const runner = String(p.runner || "auto").toLowerCase();
      const script = String(p.script || "test").trim();
      if (!/^[A-Za-z0-9:._-]+$/.test(script)) {
        throw new Error("Nombre de script inválido: " + script);
      }
      const winShellOpts = IS_WIN ? { shell: true } : {};
      if (runner === "vitest") return runExecFile("npx", ["vitest", "run"], cwd, 90_000, {}, winShellOpts);
      if (runner === "pytest") return runExecFile("pytest", ["-q"], cwd, 90_000);
      if (runner === "cargo") return runExecFile("cargo", ["test"], cwd, 90_000);
      if (runner === "pnpm") return runExecFile("pnpm", ["run", script], cwd, 90_000, {}, winShellOpts);
      if (runner === "npm") return runExecFile("npm", ["run", script], cwd, 90_000, {}, winShellOpts);
      if (await fileExists(path.join(cwd, "pnpm-lock.yaml"))) {
        return runExecFile("pnpm", ["run", script], cwd, 90_000, {}, winShellOpts);
      }
      if (await fileExists(path.join(cwd, "yarn.lock"))) {
        return runExecFile("yarn", ["run", script], cwd, 90_000, {}, winShellOpts);
      }
      if (await fileExists(path.join(cwd, "package.json"))) {
        return runExecFile("npm", ["run", script], cwd, 90_000, {}, winShellOpts);
      }
      if ((await fileExists(path.join(cwd, "pyproject.toml"))) || (await fileExists(path.join(cwd, "pytest.ini")))) {
        return runExecFile("pytest", ["-q"], cwd, 90_000);
      }
      if (await fileExists(path.join(cwd, "Cargo.toml"))) {
        return runExecFile("cargo", ["test"], cwd, 90_000);
      }
      return runExecFile("npm", ["run", script], cwd, 90_000, {}, winShellOpts);
    }
    case "env_inspect": {
      const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
      const stat = await fs.stat(target);
      const envFile = stat.isDirectory() ? path.join(target, p.file || ".env") : target;
      const raw = await fs.readFile(envFile, "utf8");
      const variables = [];
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const idx = trimmed.indexOf("=");
        if (idx === -1) continue;
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
        const isSensitive = /secret|password|token|key|dsn|auth|private/i.test(key);
        variables.push({
          key,
          configured: val.length > 0,
          preview: !val ? "(empty)" : isSensitive ? "[REDACTED len=" + val.length + "]" : val.slice(0, 48),
        });
      }
      return { path: envFile, count: variables.length, variables };
    }
    case "checkpoint_create": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      await fs.mkdir(CHECKPOINTS_DIR, { recursive: true });
      const id = "chk_" + new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14) + "_" + crypto.randomUUID().slice(0, 6);
      const archivePath = path.join(CHECKPOINTS_DIR, id + ".tar.gz");
      const tarRes = await runExecFile(
        "tar",
        [
          "--exclude=node_modules",
          "--exclude=.git",
          "--exclude=.next",
          "--exclude=.turbo",
          "--exclude=.runtime",
          "--exclude=dist",
          "-czf",
          archivePath,
          "-C",
          cwd,
          ".",
        ],
        cwd,
        60_000,
      );
      if (tarRes.exitCode !== 0) {
        throw new Error("Error al crear snapshot tar: " + tarRes.stderr);
      }
      const gitHead = await runExecFile("git", ["rev-parse", "--short", "HEAD"], cwd, 5_000);
      const indexFile = path.join(CHECKPOINTS_DIR, "index.json");
      let list = [];
      try {
        list = JSON.parse(await fs.readFile(indexFile, "utf8"));
      } catch {}
      const entry = {
        checkpointId: id,
        cwd,
        label: String(p.label || "Snapshot antes de edición IA"),
        gitCommit: gitHead.exitCode === 0 ? gitHead.stdout.trim() : null,
        archivePath,
        createdAt: new Date().toISOString(),
      };
      list.unshift(entry);
      if (list.length > 50) list = list.slice(0, 50);
      await fs.writeFile(indexFile, JSON.stringify(list, null, 2), "utf8");
      return { ok: true, ...entry };
    }
    case "checkpoint_list": {
      const indexFile = path.join(CHECKPOINTS_DIR, "index.json");
      let list = [];
      try {
        list = JSON.parse(await fs.readFile(indexFile, "utf8"));
      } catch {}
      if (p.cwd) {
        const filterCwd = assertAllowedPath(p.cwd, allowedRoots);
        list = list.filter((item) => item.cwd === filterCwd);
      }
      return { count: list.length, checkpoints: list };
    }
    case "checkpoint_restore": {
      const checkpointId = String(p.checkpointId ?? "").trim();
      if (!checkpointId) throw new Error("Falta 'checkpointId'.");
      const indexFile = path.join(CHECKPOINTS_DIR, "index.json");
      const list = JSON.parse(await fs.readFile(indexFile, "utf8"));
      const found = list.find((item) => item.checkpointId === checkpointId);
      if (!found) throw new Error("Checkpoint no encontrado: " + checkpointId);
      const targetCwd = assertAllowedPath(p.cwd || found.cwd, allowedRoots);
      const restoreRes = await runExecFile("tar", ["-xzf", found.archivePath, "-C", targetCwd], targetCwd, 60_000);
      return {
        ok: restoreRes.exitCode === 0,
        checkpointId,
        restoredTo: targetCwd,
        label: found.label,
        stderr: restoreRes.stderr,
      };
    }
    case "db_inspect_schema": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const envVars = await parseEnvFileVars(cwd);
      const dbUrl = envVars.DATABASE_URL || "";
      const detectedEngine = dbUrl.startsWith("postgres")
        ? "postgres"
        : /^mysql2?:\/\//i.test(dbUrl) || envVars.DB_CONNECTION === "mysql"
          ? "mysql"
          : p.databasePath || envVars.DB_CONNECTION === "sqlite"
            ? "sqlite"
            : "auto";
      const engine = String(p.engine && p.engine !== "auto" ? p.engine : detectedEngine).toLowerCase();
      if (engine === "sqlite" || p.databasePath) {
        const sqliteFile = assertAllowedPath(p.databasePath || envVars.DB_DATABASE || path.join(cwd, "database.sqlite"), allowedRoots);
        return runExecFile("sqlite3", [sqliteFile, ".schema"], cwd, 15_000);
      }
      if (engine === "mysql") {
        const cfg = resolveMysqlConfig(envVars);
        const args = ["-h", cfg.host, "-P", cfg.port, "-u", cfg.user, "--batch"];
        if (cfg.database) args.push(cfg.database);
        args.push(
          "-e",
          "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position LIMIT 250;",
        );
        return runExecFile("mysql", args, cwd, 15_000, cfg.password ? { MYSQL_PWD: cfg.password } : {});
      }
      if (dbUrl) {
        return runExecFile(
          "psql",
          [
            dbUrl,
            "-c",
            "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position LIMIT 250;",
          ],
          cwd,
          15_000,
        );
      }
      throw new Error("No se detectó DATABASE_URL, configuración MySQL ni archivo SQLite en " + cwd);
    }
    case "db_query_readonly": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const query = String(p.query ?? "").trim();
      assertSafeReadOnlySql(query);
      const envVars = await parseEnvFileVars(cwd);
      const dbUrl = envVars.DATABASE_URL || "";
      const detectedEngine = dbUrl.startsWith("postgres")
        ? "postgres"
        : /^mysql2?:\/\//i.test(dbUrl) || envVars.DB_CONNECTION === "mysql"
          ? "mysql"
          : p.databasePath || envVars.DB_CONNECTION === "sqlite"
            ? "sqlite"
            : "auto";
      const engine = String(p.engine && p.engine !== "auto" ? p.engine : detectedEngine).toLowerCase();
      if (engine === "sqlite" || p.databasePath) {
        const sqliteFile = assertAllowedPath(p.databasePath || envVars.DB_DATABASE || path.join(cwd, "database.sqlite"), allowedRoots);
        return runExecFile("sqlite3", ["-header", "-column", sqliteFile, query], cwd, 20_000);
      }
      if (engine === "mysql") {
        const cfg = resolveMysqlConfig(envVars);
        const args = ["-h", cfg.host, "-P", cfg.port, "-u", cfg.user, "--batch"];
        if (cfg.database) args.push(cfg.database);
        args.push("-e", query);
        return runExecFile("mysql", args, cwd, 20_000, cfg.password ? { MYSQL_PWD: cfg.password } : {});
      }
      if (dbUrl) {
        return runExecFile("psql", [dbUrl, "-c", query], cwd, 20_000);
      }
      throw new Error("No se detectó DATABASE_URL, configuración MySQL ni archivo SQLite en " + cwd);
    }

    // ── 3. Git Version Control (7 tools) ───────────────────────
    case "git_status":
    case "git.status": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      return runExecFile("git", ["status", "--short", "--branch"], cwd);
    }
    case "git_diff":
    case "git.diff": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const args = p.staged ? ["diff", "--staged"] : ["diff"];
      if (p.file) args.push("--", String(p.file));
      return runExecFile("git", args, cwd);
    }
    case "git_log": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const limit = String(Math.min(Math.max(Number(p.limit) || 15, 1), 100));
      return runExecFile("git", ["log", "-n", limit, "--oneline", "--decorate"], cwd);
    }
    case "git_show": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const ref = String(p.ref || "HEAD").trim();
      return runExecFile("git", ["show", "--stat", "--patch", ref], cwd);
    }
    case "git_branches": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      return runExecFile("git", ["branch", "-a", "-vv"], cwd);
    }
    case "git_worktrees": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      return runExecFile("git", ["worktree", "list"], cwd);
    }
    case "git_command": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const args = Array.isArray(p.args) ? p.args.map(String) : [];
      if (args.length === 0) throw new Error("Falta el arreglo 'args' para git_command.");
      return runExecFile("git", args, cwd);
    }

    // ── 4. Terminal, Background Jobs & Tmux (12 tools) ─────────
    case "run_command":
    case "shell.exec": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const command = String(p.command ?? "").trim();
      if (!command) throw new Error("Falta el parámetro 'command'.");
      assertSafeCommand(command);
      if (p.sandbox === "docker") {
        const image = String(p.dockerImage || "node:22-alpine").trim();
        return runExecFile(
          "docker",
          [
            "run",
            "--rm",
            "--network",
            "none",
            "-v",
            cwd + ":/workspace",
            "-w",
            "/workspace",
            image,
            "sh",
            "-c",
            command,
          ],
          cwd,
          p.timeoutMs || 60_000,
        );
      }
      return runShell(command, cwd, p.timeoutMs);
    }
    case "job_start": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const command = String(p.command ?? "").trim();
      if (!command) throw new Error("Falta el parámetro 'command'.");
      assertSafeCommand(command);
      return startBackgroundJob(command, cwd);
    }
    case "job_status": {
      const job = backgroundJobs.get(String(p.jobId));
      if (!job) throw new Error("Trabajo no encontrado: " + p.jobId);
      return {
        jobId: job.id,
        pid: job.pid,
        command: job.command,
        cwd: job.cwd,
        status: job.status,
        exitCode: job.exitCode,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        totalLines: job.output.length,
      };
    }
    case "job_output": {
      const job = backgroundJobs.get(String(p.jobId));
      if (!job) throw new Error("Trabajo no encontrado: " + p.jobId);
      const tail = Math.min(Math.max(Number(p.lines) || 100, 1), 1000);
      return {
        jobId: job.id,
        status: job.status,
        exitCode: job.exitCode,
        totalLines: job.output.length,
        output: job.output.slice(-tail).join("\n"),
      };
    }
    case "job_list":
      return {
        jobs: Array.from(backgroundJobs.values()).map((j) => ({
          jobId: j.id,
          command: j.command,
          cwd: j.cwd,
          status: j.status,
          pid: j.pid,
          exitCode: j.exitCode,
          startedAt: j.startedAt,
          finishedAt: j.finishedAt,
        })),
      };
    case "job_cancel": {
      const job = backgroundJobs.get(String(p.jobId));
      if (!job) throw new Error("Trabajo no encontrado: " + p.jobId);
      try {
        job.child.kill("SIGTERM");
        job.status = "cancelled";
        job.finishedAt = new Date().toISOString();
      } catch {}
      return { ok: true, jobId: job.id, status: job.status };
    }
    case "tmux_list":
      return runExecFile("tmux", ["list-sessions"], os.homedir());
    case "tmux_panes": {
      const args = ["list-panes", "-a", "-F", "#{session_name}:#{window_index}.#{pane_index} pid=#{pane_pid} cmd=#{pane_current_command} path=#{pane_current_path}"];
      if (p.session) {
        return runExecFile("tmux", ["list-panes", "-t", String(p.session), "-F", "#{session_name}:#{window_index}.#{pane_index} pid=#{pane_pid} cmd=#{pane_current_command} path=#{pane_current_path}"], os.homedir());
      }
      return runExecFile("tmux", args, os.homedir());
    }
    case "tmux_create": {
      const session = String(p.session ?? "").trim();
      if (!session) throw new Error("Falta el nombre de sesión 'session'.");
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const args = ["new-session", "-d", "-s", session, "-c", cwd];
      if (p.command) {
        const cmdStr = String(p.command);
        assertSafeCommand(cmdStr);
        args.push(cmdStr);
      }
      return runExecFile("tmux", args, cwd);
    }
    case "tmux_capture": {
      const target = String(p.target ?? "");
      const lines = String(Math.min(Math.max(Number(p.lines) || 80, 1), 500));
      return runExecFile("tmux", ["capture-pane", "-p", ...(target ? ["-t", target] : []), "-S", "-" + lines], os.homedir());
    }
    case "tmux_send": {
      const target = String(p.target ?? "");
      const text = String(p.text ?? "");
      assertSafeCommand(text);
      const args = ["send-keys", ...(target ? ["-t", target] : []), text];
      if (p.enter !== false) args.push("Enter");
      return runExecFile("tmux", args, os.homedir());
    }
    case "tmux_interrupt": {
      const target = String(p.target ?? "").trim();
      if (!target) throw new Error("Falta 'target' (sesión o panel de tmux).");
      if (p.killSession) {
        return runExecFile("tmux", ["kill-session", "-t", target], os.homedir());
      }
      return runExecFile("tmux", ["send-keys", "-t", target, "C-c"], os.homedir());
    }

    // ── 5. System, Network, Processes & Containers (9 tools) ───
    case "system_snapshot":
      return {
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        uptimeSec: Math.round(os.uptime()),
        totalMemMb: Math.round(os.totalmem() / 1024 / 1024),
        freeMemMb: Math.round(os.freemem() / 1024 / 1024),
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? "unknown",
        loadavg: os.loadavg(),
        homedir: os.homedir(),
        allowedRoots,
      };
    case "disk_usage": {
      const target = assertAllowedPath(p.path || os.homedir(), allowedRoots);
      if (IS_WIN) {
        return runExecFile(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Get-PSDrive -PSProvider FileSystem | Select-Object Name,Used,Free,Root | Format-Table -AutoSize",
          ],
          target,
        );
      }
      const [dfRes, duRes] = await Promise.all([
        runExecFile("df", ["-h", target], os.homedir(), 15_000),
        runExecFile("du", ["-sh", target], os.homedir(), 15_000),
      ]);
      return {
        exitCode: dfRes.exitCode,
        stdout: [dfRes.stdout, duRes.stdout].filter(Boolean).join("\n"),
        stderr: [dfRes.stderr, duRes.stderr].filter(Boolean).join("\n"),
        timedOut: dfRes.timedOut || duRes.timedOut,
      };
    }
    case "process_list": {
      if (IS_WIN) {
        return runShell("tasklist /FO TABLE | more", os.homedir(), 10_000);
      }
      return runShell("ps aux --sort=-%mem 2>/dev/null | head -n 40 || ps aux | head -n 40", os.homedir(), 10_000);
    }
    case "process_info": {
      const pid = Number(p.pid);
      if (!Number.isInteger(pid) || pid <= 0) throw new Error("PID inválido.");
      if (p.signal) {
        process.kill(pid, String(p.signal));
        return { ok: true, pid, signalSent: String(p.signal) };
      }
      if (IS_WIN) {
        return runShell("tasklist /FI \"PID eq " + pid + "\" /V", os.homedir(), 10_000);
      }
      return runShell("ps -p " + pid + " -o pid,ppid,user,%cpu,%mem,etime,stat,args && ls -l /proc/" + pid + "/cwd 2>/dev/null || true", os.homedir(), 10_000);
    }
    case "network_status": {
      const cmd = IS_WIN
        ? "netstat -ano | findstr LISTEN"
        : "ss -tulnp 2>/dev/null || netstat -an | grep LISTEN";
      return {
        interfaces: os.networkInterfaces(),
        listening: await runShell(cmd, os.homedir(), 10_000),
      };
    }
    case "port_check":
      return checkPort(String(p.host || "127.0.0.1"), Number(p.port || 80));
    case "service_status": {
      const name = String(p.service ?? "").trim();
      if (!name) throw new Error("Falta el parámetro 'service'.");
      if (IS_WIN) {
        return runExecFile("sc.exe", ["query", name], os.homedir(), 10_000);
      }
      if (process.platform === "darwin") {
        return runExecFile("launchctl", ["list", name], os.homedir(), 10_000);
      }
      const scopeArgs = p.userScope ? ["--user"] : [];
      return runExecFile("systemctl", [...scopeArgs, "status", name, "--no-pager", "-n", "30"], os.homedir());
    }
    case "container_status": {
      const dockerRes = await runExecFile(
        "docker",
        ["ps", "-a", "--format", "table {{.Names}}\t{{.Status}}\t{{.Ports}}"],
        os.homedir(),
        10_000,
      );
      if (dockerRes.exitCode === 0) return dockerRes;
      const podmanRes = await runExecFile("podman", ["ps", "-a"], os.homedir(), 10_000);
      return podmanRes.exitCode === 0 ? podmanRes : dockerRes;
    }
    case "container_compose": {
      const cwd = assertAllowedPath(p.cwd || os.homedir(), allowedRoots);
      const action = String(p.action || "ps");
      const args = ["compose"];
      if (p.file) args.push("-f", String(p.file));
      if (action === "ps") args.push("ps");
      else if (action === "logs") args.push("logs", "--tail", String(p.tail || 80));
      else if (action === "up") args.push("up", "-d");
      else if (action === "down") args.push("down");
      else if (action === "restart") args.push("restart");
      else if (action === "config") args.push("config", "--services");
      else throw new Error("Acción de compose no soportada: " + action);
      if (p.service) args.push(String(p.service));
      return runExecFile("docker", args, cwd, 60_000);
    }

    // ── 6. HTTP, Visual CDP Inspector & File Downloads (3 runner tools) ─
    case "browser_inspect_cdp":
      return browserInspectCdpTool(p, allowedRoots);
    case "http_request": {
      const url = String(p.url ?? "");
      const method = String(p.method || "GET").toUpperCase();
      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        throw new Error("URL inválida.");
      }
      const headers = p.headers && typeof p.headers === "object" ? p.headers : {};
      const res = await fetch(url, {
        method,
        headers,
        body: method !== "GET" && method !== "HEAD" && p.body ? String(p.body) : undefined,
      });
      const text = await res.text();
      return {
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        body: truncateText(text, 64 * 1024),
      };
    }
    case "download_file": {
      const url = String(p.url ?? "");
      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        throw new Error("URL inválida.");
      }
      const dst = assertAllowedPath(p.destination, allowedRoots);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status + " al descargar " + url);
      const buf = Buffer.from(await res.arrayBuffer());
      const tmp = dst + ".hb-dl-" + crypto.randomUUID().slice(0, 8);
      await fs.writeFile(tmp, buf);
      await fs.rename(tmp, dst);
      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      return { ok: true, destination: dst, bytes: buf.length, sha256 };
    }

    default:
      throw new Error("Herramienta no soportada por el runner: " + tool);
  }
}

const POLL_TIMEOUT_MS = 60_000;
const RESULT_TIMEOUT_MS = 20_000;
const MAX_LOG_BYTES = 2 * 1024 * 1024;

// Keep the background runner daemon alive if a tool callback emits an unexpected socket/pipe error
process.on("uncaughtException", (err) => {
  console.error(
    "[hydrablack-runner] Uncaught exception (kept alive):",
    err instanceof Error ? err.stack || err.message : String(err),
  );
});
process.on("unhandledRejection", (reason) => {
  console.error(
    "[hydrablack-runner] Unhandled rejection (kept alive):",
    reason instanceof Error ? reason.stack || reason.message : String(reason),
  );
});

function isPidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && typeof err === "object" && err.code === "EPERM");
  }
}

async function rotateOversizedLogs() {
  for (const name of ["runner.log", "runner-err.log"]) {
    try {
      const p = path.join(HYDRABLACK_DIR, name);
      const st = await fs.stat(p);
      if (st.size > MAX_LOG_BYTES) {
        await fs.truncate(p, 0);
      }
    } catch {
      // Ignore if log does not exist or cannot be truncated
    }
  }
}

async function main() {
  const cfg = await loadConfig();
  const pidPath = path.join(HYDRABLACK_DIR, "runner.pid");
  // Single-instance guard + PID persistence so reboots/autostart never run duplicate pollers
  try {
    await fs.mkdir(HYDRABLACK_DIR, { recursive: true });
    if (process.env.HYDRABLACK_OTA_RESTART !== "1") {
      try {
        const existingRaw = (await fs.readFile(pidPath, "utf8")).trim();
        const existingPid = Number.parseInt(existingRaw, 10);
        if (existingPid && existingPid !== process.pid && isPidRunning(existingPid)) {
          console.log(
            "[hydrablack-runner] Another runner instance is already active (PID " +
              existingPid +
              "). Exiting duplicate.",
          );
          process.exit(0);
        }
      } catch {
        // No existing pidfile
      }
    }
    await fs.writeFile(pidPath, String(process.pid), {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Non-fatal if PID file cannot be updated
  }
  await rotateOversizedLogs();
  console.log("[hydrablack-runner] Conectado como " + cfg.runnerId + " -> " + cfg.gatewayUrl);
  console.log("[hydrablack-runner] Carpetas permitidas: " + cfg.allowedRoots.join(", "));

  let consecutiveErrors = 0;
  let consecutiveAuthRejects = 0;

  while (true) {
    try {
      const res = await fetch(
        cfg.gatewayUrl + "/runners/poll?runnerId=" + encodeURIComponent(cfg.runnerId),
        {
          method: "GET",
          headers: { Authorization: "Bearer " + cfg.runnerToken },
          // Must exceed gateway RUNNER_LONG_POLL_MS (45s) while recovering from half-open laptop sleep sockets
          signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
        },
      );

      const remoteVer = res.headers.get("x-runner-version");
      if (remoteVer && remoteVer !== AGENT_VERSION) {
        void maybePerformOtaUpdate(cfg.gatewayUrl, remoteVer, cfg.autoUpdate);
      }

      if (res.status === 204) {
        consecutiveErrors = 0;
        consecutiveAuthRejects = 0;
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        console.error("[hydrablack-runner] Poll HTTP " + res.status + ": " + text);
        if (res.status === 401 || res.status === 404) {
          consecutiveAuthRejects += 1;
          if (consecutiveAuthRejects >= 3) {
            console.error(
              "[hydrablack-runner] Device was unlinked or token revoked (HTTP " +
                res.status +
                "). Stopping runner. Run 'npx -y hydrablack' to re-link.",
            );
            process.exit(0);
          }
        } else {
          consecutiveAuthRejects = 0;
        }
        consecutiveErrors += 1;
        const backoffMs = Math.min(60_000, 4000 * 2 ** Math.min(consecutiveErrors - 1, 4));
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }

      consecutiveErrors = 0;
      consecutiveAuthRejects = 0;
      const data = await res.json();
      const job = data && data.job;
      if (!job || !job.id) continue;

      void (async () => {
        let ok = true;
        let result = null;
        let error = undefined;

        try {
          result = await executeTool(job.tool, job.params, cfg.allowedRoots);
        } catch (err) {
          ok = false;
          error = err instanceof Error ? err.message : String(err);
        }

        const resultPayload = JSON.stringify({
          runnerId: cfg.runnerId,
          jobId: job.id,
          ok,
          result,
          error,
        });
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const postRes = await fetch(cfg.gatewayUrl + "/runners/result", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + cfg.runnerToken,
              },
              body: resultPayload,
              signal: AbortSignal.timeout(RESULT_TIMEOUT_MS),
            });
            if (postRes.ok || postRes.status < 500) break;
          } catch (err) {
            if (attempt === 1) {
              console.error("[hydrablack-runner] Error enviando resultado:", err);
            }
          }
          await new Promise((r) => setTimeout(r, 1500));
        }
      })();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isExpectedTimeout = err instanceof Error && err.name === "TimeoutError";
      if (!isExpectedTimeout) {
        consecutiveErrors += 1;
        console.error("[hydrablack-runner] Error de conexión:", msg);
      } else {
        consecutiveErrors = 0;
      }
      const delayMs = isExpectedTimeout
        ? 500
        : Math.min(30_000, 4000 * 2 ** Math.min(consecutiveErrors - 1, 3));
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

main().catch((err) => {
  console.error("[hydrablack-runner] Fatal:", err);
  process.exit(1);
});
