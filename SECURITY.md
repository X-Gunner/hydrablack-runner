# Security Policy — HydraBlack Runner

## Supported Versions

Only the latest release tag published in `https://github.com/X-Gunner/hydrablack-runner` (matching `https://hydrablack.com/runner-agent.mjs`) is supported with active security patches.

## Threat Model & Local Boundaries

`hydrablack-runner` executes on the user's workstation or server under their regular unprivileged user account (never requires `root` or Administrator privileges).

* **Zero inbound listening sockets:** The runner connects strictly outbound over HTTPS/TLS to `https://hydrablack.com`.
* **Filesystem isolation:** All file tools resolve symlinks via `realpathSync` and reject paths outside `allowedRoots`.
* **Hardcoded secret denylist:** `~/.hydrablack/config.json`, SSH private keys, GPG private keys, `~/.aws/credentials`, `~/.kube/config`, `~/.docker/config.json`, `~/.npmrc`, `~/.netrc`, `~/.git-credentials`, and `~/.pypirc` are unconditionally denied.
* **OTA Integrity & Opt-out:** OTA updates verify the `x-runner-sha256` digest before atomically swapping `agent.mjs`. Enterprise users can freeze versions via `HYDRABLACK_DISABLE_OTA=1` or `"autoUpdate": false` in `~/.hydrablack/config.json`.
* **No silent Windows persistence if opted out:** Passing `-NoAutostart` (Windows) or `--no-autostart` (Linux/macOS) skips all OS login-item registrations (`HKCU\...\Run`, `LaunchAgents`, `systemd --user`).

## Reporting a Vulnerability

If you discover a security vulnerability in `runner-agent.mjs`, the installers, or the HydraBlack MCP gateway:

1. **Please do NOT open a public GitHub issue** with exploit details.
2. Email **`seguridad@hydrablack.com`** (or **`soporte@hydrablack.com`**) with steps to reproduce, affected version, and impact.
3. We acknowledge valid reports within **48 hours** and coordinate remediation before public disclosure.
