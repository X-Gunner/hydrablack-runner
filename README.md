# HydraBlack MCP CLI (`hydrablack`)

Connect **Google Gemini**, **Claude**, **ChatGPT**, and **Meta Muse** directly to your local files, Git, terminal, and remote VPS — with **zero open ports**, **OAuth 2.1**, and **zero third-party runtime dependencies**.

Works identically on **Windows, macOS, and Linux** (Node.js 18+).

## Quick Start

```bash
npx -y hydrablack
```

Or install globally:

```bash
npm install -g hydrablack
hydrablack
```

1. Run `npx -y hydrablack` in your terminal or PowerShell.
2. Approve the 1-click pairing code in your browser.
3. Connect your AI assistant to `https://hydrablack.com/mcp`.

## Commands

| Command | Description |
| --- | --- |
| `npx -y hydrablack` | Pair this machine (or reconnect if already linked) and start the local agent in the background |
| `npx -y hydrablack status` | Check local process status, live gateway connectivity, and allowed directories |
| `npx -y hydrablack logs` | Show recent stdout/stderr logs from the local agent |
| `npx -y hydrablack restart` | Restart the background agent and verify live connectivity |
| `npx -y hydrablack stop` | Stop the local background agent |
| `npx -y hydrablack uninstall` | Unlink this device from your workspace, revoke its runner key, remove autostart, and delete `~/.hydrablack` |

## Flags

* `--full` — Allow access to the full filesystem/root drive instead of only your user home directory.
* `--force` — Force a fresh pairing even if this machine is already linked.
* `--token <hb_pair_...>` — Pair headlessly using a one-time pairing token (for CI/VPS).
* `--no-autostart` — Do not register OS login autostart.
* `--disable-ota` — Disable automatic SHA-256 verified OTA agent updates.

## Security

* **Zero external runtime dependencies** (`dependencies: {}`).
* **Outbound HTTPS only** — no router changes, no open ports, no public exposure.
* **Least privilege by default** — restricted to your user home directory unless `--full` is passed, with built-in blocking for SSH keys, cloud credentials, and destructive shell patterns.
* **100% open-source (MIT)** — auditable at [github.com/X-Gunner/hydrablack-runner](https://github.com/X-Gunner/hydrablack-runner).

## Links

* Platform: [https://hydrablack.com](https://hydrablack.com)
* Source & Audit: [https://github.com/X-Gunner/hydrablack-runner](https://github.com/X-Gunner/hydrablack-runner)
