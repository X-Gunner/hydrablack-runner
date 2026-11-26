# HydraBlack MCP — Local Runner & Installers

[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](./LICENSE)
[![Version](https://img.shields.io/badge/Runner-v5.6.0-111111.svg)](#verify-byte-for-byte-integrity)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0%20npm%20packages-059669.svg)](#architecture)

Official, 100% open-source, auditable local runner agent and install/uninstall scripts for **[HydraBlack MCP](https://hydrablack.com)** — the zero-port-forwarding bridge that connects **Google Gemini**, **Claude**, **Meta Muse**, and any MCP client to your workstation or VPS.

> **Why is this repository public?**
> You should never blindly pipe an opaque installer into your shell. Every single byte served by `https://hydrablack.com/runner-agent.mjs`, `/install.sh`, `/install.ps1`, `/install.mjs`, `/uninstall.sh`, and `/uninstall.ps1` is mirrored directly here with verifiable SHA-256 checksums.

---

## Verify Byte-for-Byte Integrity

Before executing anything on your machine, you can verify that the live production files served by `hydrablack.com` are **100% identical** to this repository:

```bash
# Compare live agent against GitHub (0 output = byte-for-byte identical)
diff -u <(curl -fsSL https://hydrablack.com/runner-agent.mjs) \
        <(curl -fsSL https://raw.githubusercontent.com/X-Gunner/hydrablack-runner/main/runner-agent.mjs)

# Compare live Linux/macOS installer against GitHub
diff -u <(curl -fsSL https://hydrablack.com/install.sh) \
        <(curl -fsSL https://raw.githubusercontent.com/X-Gunner/hydrablack-runner/main/install.sh)

# Verify local checksums against SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

Current `runner-agent.mjs` (`v5.6.0`) SHA-256:

```text
79cf94f140acec199b7a0e04625b3f1598cc7a86f84a448205d2b3648a06f865
```

Production also sends this exact digest in the `x-runner-sha256` HTTP response header.

---

## What the Installer Touches (Full Transparency)

| Item | Location / Behavior | Why |
| :--- | :--- | :--- |
| **Config & token** | `~/.hydrablack/config.json` (`chmod 600`) | Stores `gatewayUrl`, `runnerId`, `runnerToken`, and your `allowedRoots`. |
| **Agent runtime** | `~/.hydrablack/agent.mjs` | Single-file, zero-dependency Node.js (`>=18`) ESM script. |
| **Portable Node** *(optional)* | `~/.hydrablack/bin/node` | Downloaded from official `nodejs.org` **only** if Node.js 18+ is missing. |
| **CLI helper** | `~/.hydrablack/bin/hydrablack-runner` | Provides `status`, `logs`, `restart`, `stop`, and `uninstall`. |
| **Background service** | `systemd --user` (Linux), `LaunchAgents` (macOS), or `HKCU\...\Run` (Windows) | Keeps your runner available after reboot. **Opt-out with `--no-autostart` / `-NoAutostart`.** |
| **Outbound network** | HTTPS long-polling to `https://hydrablack.com` | **Zero inbound ports opened.** Never exposes your IP or LAN. |
| **Anti-abuse fingerprint** | One-way truncated `SHA-256` hash | Prevents free-trial multi-account abuse. Raw MAC addresses or files are **never** uploaded. |

---

## Installation (With Optional Enterprise Flags)

### Inspect first, then run (Linux / macOS / WSL)

```bash
curl -fsSL https://hydrablack.com/install.sh -o install.sh
less install.sh
bash install.sh
```

**Enterprise / strict flags:**

```bash
# Disable persistent autostart (systemd / LaunchAgent) and disable OTA auto-updates:
curl -fsSL https://hydrablack.com/install.sh | bash -s -- --no-autostart --disable-ota
```

### Windows (PowerShell)

```powershell
# Standard interactive setup:
irm "https://hydrablack.com/install.ps1" | iex

# Inspect first, or run without Windows Registry autostart / OTA updates:
Invoke-WebRequest "https://hydrablack.com/install.ps1" -OutFile install.ps1
.\install.ps1 -NoAutostart -DisableOta
```

### Environment Variables

* `HYDRABLACK_DISABLE_OTA=1` (or `"autoUpdate": false` in `~/.hydrablack/config.json`) — freezes your runner version and disables automatic OTA updates.
* `HYDRABLACK_NO_AUTOSTART=1` — prevents creating `systemd`, `LaunchAgent`, or Windows `HKCU\...\Run` autostart entries.
* `HYDRABLACK_HOME=/custom/path` — overrides `~/.hydrablack`.

---

## Built-In Local Security Guardrails

Even before any cloud policy is applied, `runner-agent.mjs` enforces hard local boundaries directly on your machine:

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

Removes the runner token from the server, stops the background service, removes autostart & `PATH` entries, and deletes `~/.hydrablack`:

```bash
# Linux / macOS
curl -fsSL https://hydrablack.com/uninstall.sh | bash
```

```powershell
# Windows (PowerShell)
irm "https://hydrablack.com/uninstall.ps1" | iex
```

---

## Security Disclosures & Links

* **Security Policy:** See [`SECURITY.md`](./SECURITY.md)
* **Architecture & Privacy:** [https://hydrablack.com/security](https://hydrablack.com/security)
* **Maintainer:** [Cristofher Robles (@X-Gunner)](https://github.com/X-Gunner)
* **License:** MIT — applies to the runner agent and installer scripts in this repository. The HydraBlack Cloud Control Plane & MCP Gateway remain proprietary SaaS infrastructure.
