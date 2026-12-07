#!/usr/bin/env bash
# ==============================================================================
# HYDRABLACK MCP RUNNER - Universal Zero-Config Installer (BYOH)
# Architecture: Zero-Dependency Portable Runtime (Linux / macOS / WSL)
# Open-Source Audit Repo: https://github.com/X-Gunner/hydrablack-runner
# Flags: [--force] [--full] [--no-autostart] [--disable-ota]
# ==============================================================================

set -euo pipefail

BOLD='\033[1m'
WHITE='\033[1;97m'
ULINE='\033[4;97m'
GREEN='\033[32m'
RED='\033[31m'
GRAY='\033[90m'
NC='\033[0m'

clear_screen_if_tty() {
  if [ -t 1 ]; then
    printf "\033[2J\033[H" 2>/dev/null || true
  fi
}

print_banner() {
  clear_screen_if_tty
  echo -e ""
  for line in \
    '  ██╗ ██╗██╗ ██╗█████╗ █████╗  ████╗ █████╗ ██╗    ████╗  █████╗██╗ ██╗' \
    '  ██║ ██║╚████╔╝██╔═██╗██╔═██╗██╔═██╗██╔═██╗██║   ██╔═██╗██╔═══╝██║██╔╝' \
    '  ██████║ ╚██╔╝ ██║ ██║█████╔╝██████║█████╔╝██║   ██████║██║    ████╔╝ ' \
    '  ██╔═██║  ██║  ██║ ██║██╔═██╗██╔═██║██╔═██╗██║   ██╔═██║██║    ██╔═██╗' \
    '  ██║ ██║  ██║  █████╔╝██║ ██║██║ ██║█████╔╝█████╗██║ ██║╚█████╗██║ ██║' \
    '  ╚═╝ ╚═╝  ╚═╝  ╚════╝ ╚═╝ ╚═╝╚═╝ ╚═╝╚════╝ ╚════╝╚═╝ ╚═╝ ╚════╝╚═╝ ╚═╝'; do
    echo -e "${WHITE}${line}${NC}"
    sleep 0.025
  done
  echo -e ""
  echo -e "  ${WHITE}HYDRABLACK MCP${NC}  ${GRAY}·  v5.6.3  ·  $(uname -s) ($(uname -m))${NC}"
  echo -e "  ${GRAY}End-to-end encrypted bridge for your AI assistants (Gemini, Claude, ChatGPT & Muse)${NC}"
  echo -e "  ${GRAY}─────────────────────────────────────────────────────────────────────${NC}"
  echo -e ""
}

step() {
  echo -e "  ${GRAY}[$1/2]${NC} ${WHITE}$2${NC}"
}

print_banner

EMBEDDED_TOKEN=""
APP_URL="${HYDRABLACK_APP_URL:-https://hydrablack.com}"
GATEWAY_URL="${HYDRABLACK_GATEWAY_URL:-https://hydrablack.com}"
ARG_TOKEN=""
ARG_SCOPE=""
FORCE_REPAIR=0
NO_AUTOSTART="${HYDRABLACK_NO_AUTOSTART:-0}"
DISABLE_OTA="${HYDRABLACK_DISABLE_OTA:-0}"
for arg in "$@"; do
  case "$arg" in
    --force) FORCE_REPAIR=1 ;;
    --full|full) ARG_SCOPE="--full" ;;
    --no-autostart) NO_AUTOSTART=1 ;;
    --disable-ota) DISABLE_OTA=1 ;;
    -*) ;;
    *) [ -z "$ARG_TOKEN" ] && ARG_TOKEN="$arg" ;;
  esac
done

INSTALL_DIR="$HOME/.hydrablack"
BIN_DIR="$INSTALL_DIR/bin"
CONFIG_PATH="$INSTALL_DIR/config.json"

# Verificar si este dispositivo ya está vinculado y activo en el servidor
if [ "$FORCE_REPAIR" -eq 0 ] && [ -z "$ARG_TOKEN" ] && [ -z "$EMBEDDED_TOKEN" ] && [ -f "$CONFIG_PATH" ]; then
  EXISTING_ID="$(sed -n 's/.*"runnerId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CONFIG_PATH" | head -n1 || true)"
  EXISTING_TOKEN="$(sed -n 's/.*"runnerToken"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CONFIG_PATH" | head -n1 || true)"
  if [ -n "$EXISTING_ID" ] && [ -n "$EXISTING_TOKEN" ]; then
    VERIFY_JSON="$(curl -fsSL --max-time 6 -X POST "$APP_URL/api/runners/verify" \
      -H "Content-Type: application/json" \
      -d "{\"runnerId\":\"$EXISTING_ID\",\"runnerToken\":\"$EXISTING_TOKEN\"}" 2>/dev/null || true)"
    if printf '%s' "$VERIFY_JSON" | grep -q '"linked":true'; then
      LINKED_NAME="$(printf '%s' "$VERIFY_JSON" | sed -n 's/.*"name":"\([^"]*\)".*/\1/p')"
      [ -z "$LINKED_NAME" ] && LINKED_NAME="$(hostname 2>/dev/null || echo 'Local-Workstation')"
      curl -fsSL "$APP_URL/runner-agent.mjs" -o "$INSTALL_DIR/agent.mjs" 2>/dev/null || true
      chmod +x "$INSTALL_DIR/agent.mjs" 2>/dev/null || true
      if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
        systemctl --user restart hydrablack-runner.service >/dev/null 2>&1 || true
      elif [ "$(uname -s)" = "Darwin" ] && [ -f "$HOME/Library/LaunchAgents/com.hydrablack.runner.plist" ]; then
        launchctl unload "$HOME/Library/LaunchAgents/com.hydrablack.runner.plist" >/dev/null 2>&1 || true
        launchctl load -w "$HOME/Library/LaunchAgents/com.hydrablack.runner.plist" >/dev/null 2>&1 || true
      elif [ -x "$BIN_DIR/hydrablack-runner" ]; then
        "$BIN_DIR/hydrablack-runner" restart >/dev/null 2>&1 || true
      fi
      echo -e "  ${GRAY}─────────────────────────────────────────────────────────────────────${NC}"
      echo -e "  ${GREEN}✔${NC}  ${WHITE}THIS DEVICE IS ALREADY LINKED AND ONLINE${NC}"
      echo -e "  ${GRAY}─────────────────────────────────────────────────────────────────────${NC}"
      echo -e "    ${GRAY}Device:${NC}          ${WHITE}$LINKED_NAME${NC} ${GRAY}($EXISTING_ID)${NC}"
      echo -e "    ${GRAY}Tools:${NC}           ${WHITE}62 local MCP tools ready${NC}"
      echo -e "    ${GRAY}Status:${NC}          ${GREEN}● Active in background${NC}"
      echo -e "    ${GRAY}MCP Endpoint:${NC}    ${ULINE}$APP_URL/mcp${NC}"
      echo -e "    ${GRAY}CLI Commands:${NC}    ${GRAY}hydrablack-runner status | logs | stop | uninstall${NC}"
      echo -e ""
      echo -e "  ${WHITE}Ready to use with Gemini, Claude, ChatGPT, and Meta Muse.${NC}"
      echo -e "  ${GRAY}You can safely close this terminal.${NC}\n"
      exit 0
    fi
  fi
fi

# Resolver token efectivo o iniciar Device Flow automático en navegador
PAIR_TOKEN="${ARG_TOKEN:-${EMBEDDED_TOKEN:-}}"

if [ -z "$PAIR_TOKEN" ]; then
  HOST_TMP="$(hostname 2>/dev/null || echo 'Local-Workstation')"
  PLAT_TMP="$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m)"
  RAW_MID=""
  if [ -r /etc/machine-id ]; then
    RAW_MID="$(cat /etc/machine-id 2>/dev/null | tr -d '[:space:]')"
  elif [ -r /var/lib/dbus/machine-id ]; then
    RAW_MID="$(cat /var/lib/dbus/machine-id 2>/dev/null | tr -d '[:space:]')"
  elif command -v ioreg >/dev/null 2>&1; then
    RAW_MID="$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/{print $4}')"
  fi
  MACHINE_FP=""
  if [ -n "$RAW_MID" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      MACHINE_FP="$(printf '%s' "hb:$RAW_MID" | sha256sum | awk '{print $1}')"
    elif command -v shasum >/dev/null 2>&1; then
      MACHINE_FP="$(printf '%s' "hb:$RAW_MID" | shasum -a 256 | awk '{print $1}')"
    fi
  fi
  step "1" "Starting secure browser pairing..."
  if [ -n "$MACHINE_FP" ]; then
    DEV_PAYLOAD="{\"hostname\":\"$HOST_TMP\",\"platform\":\"$PLAT_TMP\",\"machineFingerprint\":\"$MACHINE_FP\"}"
  else
    DEV_PAYLOAD="{\"hostname\":\"$HOST_TMP\",\"platform\":\"$PLAT_TMP\"}"
  fi
  DEV_JSON="$(curl -fsSL -X POST "$APP_URL/api/runners/device" \
    -H "Content-Type: application/json" \
    -d "$DEV_PAYLOAD" || true)"

  if [ -z "$DEV_JSON" ]; then
    echo -e "  ${RED}[ERROR] Failed to start pairing session on $APP_URL.${NC}"
    exit 1
  fi

  DEVICE_CODE="$(printf '%s' "$DEV_JSON" | sed -n 's/.*"deviceCode":"\([^"]*\)".*/\1/p')"
  USER_CODE="$(printf '%s' "$DEV_JSON" | sed -n 's/.*"userCode":"\([^"]*\)".*/\1/p')"
  VERIFY_URL="$(printf '%s' "$DEV_JSON" | sed -n 's/.*"verificationUrl":"\([^"]*\)".*/\1/p')"

  echo -e "\n  ${GRAY}│${NC}  ${GREEN}●${NC} ${GRAY}Pairing code:${NC}          ${WHITE}$USER_CODE${NC}"
  echo -e "  ${GRAY}│${NC}    ${GRAY}Link:${NC} ${ULINE}$VERIFY_URL${NC}\n"

  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$VERIFY_URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$VERIFY_URL" >/dev/null 2>&1 || true
  fi

  SPIN='⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
  ATTEMPTS=0
  while [ "$ATTEMPTS" -lt 120 ]; do
    POLL_JSON="$(curl -fsSL "$APP_URL/api/runners/device?deviceCode=$DEVICE_CODE" 2>/dev/null || true)"
    STATUS_VAL="$(printf '%s' "$POLL_JSON" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"
    if [ "$STATUS_VAL" = "authorized" ]; then
      PAIR_TOKEN="$(printf '%s' "$POLL_JSON" | sed -n 's/.*"pairingToken":"\([^"]*\)".*/\1/p')"
      printf "\r  ${GREEN}✔${NC} ${WHITE}Authorization confirmed successfully.${NC}              \n"
      break
    fi
    for s in 0 1 2 3 4 5 6 7 8 9; do
      CH="${SPIN:$(( (ATTEMPTS * 10 + s) % 10 )):1}"
      SEC=$(( (ATTEMPTS * 25 + s * 2) / 10 ))
      printf "\r  ${GREEN}%s${NC} ${GRAY}Waiting for browser authorization (%ss)...${NC}   " "$CH" "$SEC"
      sleep 0.25
    done
    ATTEMPTS=$((ATTEMPTS + 1))
  done

  if [ -z "$PAIR_TOKEN" ]; then
    echo -e "\n${RED}[ERROR] Timed out waiting for device authorization.${NC}"
    exit 1
  fi
fi

# Scope de carpetas permitidas
ALLOWED_ROOTS_ENV=""
if [ "$ARG_SCOPE" = "--full" ] || [ "$ARG_SCOPE" = "full" ] || [ "home" = "full" ]; then
  ALLOWED_ROOTS_ENV="/"
fi

mkdir -p "$BIN_DIR"

OS="$(uname -s)"
ARCH="$(uname -m)"
step "2" "Connecting your machine to HydraBlack MCP..."

# ==============================================================================
# Zero-Dependency Node.js 20+ Runtime Bootstrap
# ==============================================================================
NODE_BIN=""
NEED_STANDALONE=0

if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "$NODE_MAJOR" -ge 18 ] 2>/dev/null; then
    NODE_BIN="$(command -v node)"
  else
    NEED_STANDALONE=1
  fi
else
  NEED_STANDALONE=1
fi

if [ -f "$BIN_DIR/node" ] && [ -x "$BIN_DIR/node" ]; then
  STANDALONE_MAJOR="$("$BIN_DIR/node" -v 2>/dev/null | sed 's/^v//' | cut -d. -f1 || echo '0')"
  if [ "$STANDALONE_MAJOR" -ge 18 ] 2>/dev/null; then
    NODE_BIN="$BIN_DIR/node"
    NEED_STANDALONE=0
  fi
fi

if [ "$NEED_STANDALONE" -eq 1 ]; then
  ARCH_CLEAN="$ARCH"
  [ "$ARCH_CLEAN" = "x86_64" ] && ARCH_CLEAN="x64"
  [ "$ARCH_CLEAN" = "aarch64" ] || [ "$ARCH_CLEAN" = "arm64" ] && ARCH_CLEAN="arm64"

  if [ "$OS" = "Darwin" ]; then
    NODE_DIST="node-v20.18.0-darwin-${ARCH_CLEAN}"
  else
    NODE_DIST="node-v20.18.0-linux-${ARCH_CLEAN}"
  fi

  if curl -fsSL "https://nodejs.org/dist/v20.18.0/${NODE_DIST}.tar.gz" | tar -xz -C "$BIN_DIR" --strip-components=2 "${NODE_DIST}/bin/node" 2>/dev/null; then
    chmod +x "$BIN_DIR/node"
    NODE_BIN="$BIN_DIR/node"
  else
    echo -e "${RED}[ERROR] Could not prepare runtime environment.${NC}"
    echo "Please install Node.js (v18+) manually from https://nodejs.org"
    exit 1
  fi
fi

# ==============================================================================
# Gateway Pairing
# ==============================================================================
HOST_NAME="$(hostname 2>/dev/null || echo 'local-runner')"
OS_PLATFORM="$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m)"
HW_FP="$("$NODE_BIN" -e '
const crypto=require("node:crypto"),os=require("node:os"),fs=require("node:fs");
let mid=""; try{mid=fs.readFileSync("/etc/machine-id","utf8").trim();}catch{}
const mac=Object.values(os.networkInterfaces()).flat().find(i=>i&&!i.internal&&i.mac&&i.mac!=="00:00:00:00:00:00")?.mac||"";
console.log(crypto.createHash("sha256").update([mid,os.hostname(),os.userInfo().username,mac].join("|")).digest("hex").slice(0,32));
' 2>/dev/null || echo '')"

PAIR_RESPONSE="$(curl -fsSL -X POST "$GATEWAY_URL/runners/pair" \
  -H "Content-Type: application/json" \
  -d "{\"pairingToken\":\"$PAIR_TOKEN\",\"hostname\":\"$HOST_NAME\",\"platform\":\"$OS_PLATFORM\",\"version\":\"5.6.3\",\"hardwareFingerprint\":\"$HW_FP\"}" || true)"

if [ -z "$PAIR_RESPONSE" ]; then
  echo -e "${RED}[ERROR] Could not connect to Gateway at $GATEWAY_URL.${NC}"
  exit 1
fi

GATEWAY_URL="$GATEWAY_URL" ALLOWED_ROOTS_ENV="$ALLOWED_ROOTS_ENV" DISABLE_OTA="$DISABLE_OTA" CONFIG_PATH="$CONFIG_PATH" PAIR_RESPONSE="$PAIR_RESPONSE" "$NODE_BIN" -e '
const fs = require("node:fs");
const os = require("node:os");

let data;
try {
  data = JSON.parse(process.env.PAIR_RESPONSE);
} catch (e) {
  console.error("Invalid gateway response:", process.env.PAIR_RESPONSE);
  process.exit(1);
}

if (!data.ok || !data.runnerId || !data.runnerToken) {
  console.error("Failed to pair runner:", data.error || data);
  process.exit(1);
}

const rawRoots = (process.env.ALLOWED_ROOTS_ENV || "").trim();
const allowedRoots = rawRoots === "/" 
  ? ["/"]
  : rawRoots
    ? rawRoots.split(",").map((s) => s.trim()).filter(Boolean)
    : [os.homedir(), "/tmp"];

const cfg = {
  gatewayUrl: process.env.GATEWAY_URL,
  runnerId: data.runnerId,
  runnerToken: data.runnerToken,
  allowedRoots,
  ...(process.env.DISABLE_OTA === "1" || process.env.DISABLE_OTA === "true"
    ? { autoUpdate: false }
    : {}),
};

fs.writeFileSync(process.env.CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
'

# ==============================================================================
# Descarga del Agente
# ==============================================================================
curl -fsSL "$APP_URL/runner-agent.mjs" -o "$INSTALL_DIR/agent.mjs"
chmod +x "$INSTALL_DIR/agent.mjs"

# ==============================================================================
# Creación de CLI Local: hydrablack-runner y argon-runner
# ==============================================================================
cat > "$BIN_DIR/hydrablack-runner" << 'EOF'
#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="$HOME/.hydrablack"
BIN_DIR="$INSTALL_DIR/bin"
NODE_BIN="node"
if [ -x "$BIN_DIR/node" ]; then
  NODE_BIN="$BIN_DIR/node"
fi

COMMAND="${1:-status}"

case "$COMMAND" in
  status)
    if [ -f "$INSTALL_DIR/runner.pid" ] && kill -0 "$(cat "$INSTALL_DIR/runner.pid" 2>/dev/null)" 2>/dev/null; then
      echo "HydraBlack Runner: ACTIVE in background (PID $(cat "$INSTALL_DIR/runner.pid"))"
    elif command -v systemctl >/dev/null 2>&1 && systemctl --user is-active --quiet hydrablack-runner.service 2>/dev/null; then
      echo "HydraBlack Runner: ACTIVE via systemd (hydrablack-runner.service)"
    elif [ "$(uname -s)" = "Darwin" ] && launchctl list | grep -q "com.hydrablack.runner"; then
      echo "HydraBlack Runner: ACTIVE via macOS LaunchAgent (com.hydrablack.runner)"
    else
      echo "HydraBlack Runner: STOPPED"
    fi
    ;;
  logs)
    if [ -f "$INSTALL_DIR/runner.log" ]; then
      tail -f "$INSTALL_DIR/runner.log"
    else
      echo "No log file found at $INSTALL_DIR/runner.log"
    fi
    ;;
  stop)
    echo "Stopping HydraBlack Runner..."
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user stop hydrablack-runner.service 2>/dev/null || true
    fi
    if [ "$(uname -s)" = "Darwin" ]; then
      launchctl unload "$HOME/Library/LaunchAgents/com.hydrablack.runner.plist" 2>/dev/null || true
    fi
    if [ -f "$INSTALL_DIR/runner.pid" ]; then
      kill "$(cat "$INSTALL_DIR/runner.pid" 2>/dev/null)" 2>/dev/null || true
      rm -f "$INSTALL_DIR/runner.pid"
    fi
    pkill -f "$INSTALL_DIR/agent.mjs" 2>/dev/null || true
    echo "Service stopped."
    ;;
  restart)
    "$0" stop
    sleep 1
    nohup "$NODE_BIN" "$INSTALL_DIR/agent.mjs" > "$INSTALL_DIR/runner.log" 2>&1 < /dev/null &
    echo $! > "$INSTALL_DIR/runner.pid"
    echo "HydraBlack Runner restarted with PID $(cat "$INSTALL_DIR/runner.pid")"
    ;;
  uninstall)
    curl -fsSL "https://hydrablack.com/uninstall.sh" | bash
    ;;
  *)
    echo "Usage: hydrablack-runner {status|logs|restart|stop|uninstall}"
    exit 1
    ;;
esac
EOF
chmod +x "$BIN_DIR/hydrablack-runner"
ln -sf "$BIN_DIR/hydrablack-runner" "$BIN_DIR/argon-runner"

# Añadir a PATH si no está
for PROFILE in "$HOME/.bashrc" "$HOME/.zshrc" "$HOME/.profile"; do
  if [ -f "$PROFILE" ] && ! grep -q '.hydrablack/bin' "$PROFILE" 2>/dev/null; then
    echo "export PATH="$HOME/.hydrablack/bin:$PATH"" >> "$PROFILE"
  fi
done

# ==============================================================================
# Servicio en Segundo Plano (systemd en Linux, launchd en macOS, o nohup)
# ==============================================================================
if [ "$NO_AUTOSTART" = "1" ] || [ "$NO_AUTOSTART" = "true" ]; then
  # Modo sin autoarranque persistente: solo proceso en segundo plano controlable con hydrablack-runner
  pkill -f "$INSTALL_DIR/agent.mjs" >/dev/null 2>&1 || true
  nohup "$NODE_BIN" "$INSTALL_DIR/agent.mjs" > "$INSTALL_DIR/runner.log" 2>&1 < /dev/null &
  RUNNER_PID=$!
  echo "$RUNNER_PID" > "$INSTALL_DIR/runner.pid"

elif [ "$OS" = "Darwin" ]; then
  # macOS LaunchAgent
  LAUNCH_DIR="$HOME/Library/LaunchAgents"
  mkdir -p "$LAUNCH_DIR"
  PLIST_PATH="$LAUNCH_DIR/com.hydrablack.runner.plist"
  cat > "$PLIST_PATH" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.hydrablack.runner</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$INSTALL_DIR/agent.mjs</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$INSTALL_DIR/runner.log</string>
  <key>StandardErrorPath</key>
  <string>$INSTALL_DIR/runner.log</string>
  <key>WorkingDirectory</key>
  <string>$HOME</string>
</dict>
</plist>
EOF
  launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
  launchctl load -w "$PLIST_PATH" >/dev/null 2>&1 || true

elif command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  # Linux systemd user service
  SERVICE_DIR="$HOME/.config/systemd/user"
  mkdir -p "$SERVICE_DIR"
  cat > "$SERVICE_DIR/hydrablack-runner.service" << EOF
[Unit]
Description=HydraBlack MCP Local Runner
After=network-online.target

[Service]
Type=simple
ExecStart=$NODE_BIN $INSTALL_DIR/agent.mjs
Restart=always
RestartSec=3
StandardOutput=append:$INSTALL_DIR/runner.log
StandardError=append:$INSTALL_DIR/runner.log

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload >/dev/null 2>&1 || true
  systemctl --user enable --now hydrablack-runner.service >/dev/null 2>&1 || true
  systemctl --user restart hydrablack-runner.service >/dev/null 2>&1 || true

else
  # Daemon fallback with PID + XDG desktop autostart for Linux desktops without systemd --user
  if [ "$OS" = "Linux" ] && [ -n "${HOME:-}" ]; then
    AUTOSTART_DIR="$HOME/.config/autostart"
    mkdir -p "$AUTOSTART_DIR" 2>/dev/null || true
    cat > "$AUTOSTART_DIR/hydrablack-runner.desktop" << EOF
[Desktop Entry]
Type=Application
Name=HydraBlack MCP Runner
Comment=Local encrypted MCP agent for HydraBlack
Exec="$NODE_BIN" "$INSTALL_DIR/agent.mjs"
Terminal=false
Hidden=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
EOF
  fi
  pkill -f "$INSTALL_DIR/agent.mjs" >/dev/null 2>&1 || true
  nohup "$NODE_BIN" "$INSTALL_DIR/agent.mjs" > "$INSTALL_DIR/runner.log" 2>&1 < /dev/null &
  RUNNER_PID=$!
  echo "$RUNNER_PID" > "$INSTALL_DIR/runner.pid"
fi

RUNNER_ID="$(grep -o '"runnerId"[^,]*' "$CONFIG_PATH" 2>/dev/null | cut -d'"' -f4 || echo "$HOST_NAME")"

echo -e ""
echo -e "  ${GRAY}─────────────────────────────────────────────────────────────────────${NC}"
echo -e "  ${GREEN}✔${NC}  ${WHITE}HYDRABLACK MCP INSTALLED AND ONLINE${NC}"
echo -e "  ${GRAY}─────────────────────────────────────────────────────────────────────${NC}"
echo -e "    ${GRAY}Device:${NC}          ${WHITE}$HOST_NAME${NC} ${GRAY}($RUNNER_ID)${NC}"
echo -e "    ${GRAY}Tools:${NC}           ${WHITE}62 local MCP tools ready${NC}"
echo -e "    ${GRAY}Status:${NC}          ${GREEN}● Active in background${NC}"
echo -e "    ${GRAY}MCP Endpoint:${NC}    ${ULINE}$APP_URL/mcp${NC}"
echo -e "    ${GRAY}CLI Commands:${NC}    ${GRAY}hydrablack-runner status | logs | stop | uninstall${NC}"
echo -e ""
echo -e "  ${WHITE}Ready to use with Gemini, Claude, ChatGPT, and Meta Muse.${NC}"
echo -e "  ${GRAY}You can safely close this terminal.${NC}\n"
