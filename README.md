# HydraBlack MCP — Official CLI & Local Runner (`hydrablack`)

[![npm version](https://img.shields.io/npm/v/hydrablack.svg)](https://www.npmjs.com/package/hydrablack)
[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/Runner-v5.6.0-111111.svg)](#verify-byte-for-byte-integrity)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0%20npm%20packages-059669.svg)](#what-the-cli-touches-full-transparency)

Official, 100% open-source, auditable CLI (`hydrablack` on npm) and local runner agent for **[HydraBlack MCP](https://hydrablack.com)** — the zero-port-forwarding bridge that connects **Google Gemini**, **Claude**, **ChatGPT**, **Meta Muse**, and any MCP client to your workstation or VPS.

> **Why is this repository public?**
> You should never run opaque code on your machine. Every single file published in the [`hydrablack`](https://www.npmjs.com/package/hydrablack) npm package (`bin/cli.mjs`, `lib/platform.mjs`, `lib/agent.mjs`) and served by `https://hydrablack.com/runner-agent.mjs` is mirrored directly here with verifiable SHA-256 checksums and **zero third-party runtime dependencies** (`dependencies: {}`).

---

## Quick Start (Windows · macOS · Linux)

Requires **Node.js 18+**:

```bash
npx -y hydrablack
```

Or install globally:

```bash
npm install -g hydrablack
hydrablack
```

### CLI Commands

```bash
npx -y hydrablack                # Pair this machine (or reconnect) and verify live online status
npx -y hydrablack status         # Check local PID, live server presence, and allowed folders
npx -y hydrablack logs           # Inspect recent runner.log and runner-err.log output
npx -y hydrablack restart        # Restart the background daemon cleanly
npx -y hydrablack stop           # Stop the local background agent
npx -y hydrablack uninstall      # Unlink device, revoke key, remove autostart, delete ~/.hydrablack
```

**Optional flags:** `--full`, `--force`, `--token <hb_pair_...>`, `--no-autostart`, `--disable-ota`.

---

## Verify Byte-for-Byte Integrity

Before running anything on your machine, you can verify that the npm package and production endpoints match this repository **byte-for-byte**:

```bash
# Compare live agent served by hydrablack.com against GitHub (0 output = identical)
diff -u <(curl -fsSL https://hydrablack.com/runner-agent.mjs) \
        <(curl -fsSL https://raw.githubusercontent.com/X-Gunner/hydrablack-runner/main/lib/agent.mjs)

# Verify local checksums against SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt

# Run the built-in CLI security & E2E test suite
node --test tests/cli.test.mjs
```

Current `lib/agent.mjs` / `runner-agent.mjs` (`v5.6.0`) SHA-256:

```text
79cf94f140acec199b7a0e04625b3f1598cc7a86f84a448205d2b3648a06f865
```

Production also sends this exact digest in the `x-runner-sha256` HTTP response header.

---

## What the CLI Touches (Full Transparency)

| Item | Location / Behavior | Why |
| :--- | :--- | :--- |
| **Config & token** | `~/.hydrablack/config.json` (`chmod 600`) | Stores `appUrl`, `gatewayUrl`, `runnerId`, `runnerToken`, and your `allowedRoots`. |
| **Agent runtime** | `~/.hydrablack/agent.mjs` | Bundled single-file, zero-dependency Node.js (`>=18`) ESM script. |
| **Background service** | `systemd --user` (Linux), `LaunchAgents` (macOS), or `HKCU\...\Run` (Windows) | Keeps your runner available after reboot. **Opt-out with `--no-autostart`.** |
| **Outbound network** | HTTPS long-polling to `https://hydrablack.com` | **Zero inbound ports opened.** Never exposes your IP or LAN. |
| **Anti-abuse fingerprint** | One-way truncated `SHA-256` hash | Prevents free-trial multi-account abuse. Raw MAC addresses or files are **never** uploaded. |

---

## Alternative: Headless Linux / VPS (Without Node.js)

If your remote Linux VPS does not have Node.js installed yet, `install.sh` downloads official portable Node.js 20 automatically:

```bash
curl -fsSL https://hydrablack.com/install.sh -o install.sh
less install.sh
bash install.sh
```

### Environment Variables

* `HYDRABLACK_DISABLE_OTA=1` (or `"autoUpdate": false` in `~/.hydrablack/config.json`) — freezes your runner version and disables automatic OTA updates.
* `HYDRABLACK_NO_AUTOSTART=1` — prevents creating `systemd`, `LaunchAgent`, or Windows `HKCU\...\Run` autostart entries.
* `HYDRABLACK_HOME=/custom/path` — overrides `~/.hydrablack`.

---

## Built-In Local Security Guardrails

Even before any cloud policy is applied, `lib/agent.mjs` enforces hard local boundaries directly on your machine:

1. **Strict `allowedRoots` sandboxing:** Realpath/symlink resolution blocks path-traversal escapes outside your configured directories.
2. **Protected personal credentials (always denied):** Even if `$HOME` is inside `allowedRoots`, the runner refuses to read:
   * `~/.hydrablack/config.json`
   * Private SSH keys (`~/.ssh/id_rsa`, `id_ed25519`, `id_ecdsa`, `id_dsa`, `*.pem`, `*.key`)
   * GPG private keys (`~/.gnupg/private-keys-v1.d`)
   * Personal cloud/dev credentials (`~/.aws/credentials`, `~/.kube/config`, `~/.docker/config.json`, `~/.npmrc`, `~/.netrc`, `~/.git-credentials`, `~/.pypirc`)
3. **Destructive shell protection:** Blocks `rm -rf /`, `rm -rf ~`, `mkfs`, raw `dd of=/dev/...`, fork bombs, and `shutdown/reboot`.
4. **SHA-256 verified OTA updates:** When enabled, updates require a matching `x-runner-sha256` header and atomic file replacement (`tmp -> rename`).
5. **Read-only SQL guard:** Database inspection tools block `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `TRUNCATE`, `GRANT`, `COPY`, and file-read SQL functions locally.

---

## Clean 1-Command Uninstall

Removes the runner token from the server, stops the background service, removes autostart entries, and deletes `~/.hydrablack`:

```bash
npx -y hydrablack uninstall
```

---

## Security Disclosures & Links

* **npm Package:** [https://www.npmjs.com/package/hydrablack](https://www.npmjs.com/package/hydrablack)
* **Security Policy:** See [`SECURITY.md`](./SECURITY.md)
* **Architecture & Privacy:** [https://hydrablack.com/security](https://hydrablack.com/security)
* **Maintainer:** [Cristofher Robles (@X-Gunner)](https://github.com/X-Gunner)
* **License:** MIT — applies to the CLI, runner agent, and installer scripts in this repository. The HydraBlack Cloud Control Plane & MCP Gateway remain proprietary SaaS infrastructure.
