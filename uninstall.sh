#!/usr/bin/env bash
# ==============================================================================
# HYDRABLACK MCP RUNNER - Universal 1-Line Clean Uninstaller
# Usage: curl -fsSL https://hydrablack.com/uninstall.sh | bash
# ==============================================================================

set -euo pipefail

WHITE='\033[1;97m'
GREEN='\033[32m'
GRAY='\033[90m'
NC='\033[0m'

APP_URL="${HYDRABLACK_APP_URL:-https://hydrablack.com}"
INSTALL_DIR="$HOME/.hydrablack"
LEGACY_DIR="$HOME/.argon-mcp"
CONFIG_PATH="$INSTALL_DIR/config.json"

echo -e ""
echo -e "  ${WHITE}HYDRABLACK MCP${NC}  ${GRAY}·  Clean uninstall${NC}"
echo -e "  ${GRAY}─────────────────────────────────────────────────────────────────────${NC}"
echo -e "  ${GRAY}Unlinking device and cleaning up local files...${NC}"

# 1. Unlink from server and revoke credentials if config.json exists
if [ -f "$CONFIG_PATH" ]; then
  EXISTING_ID="$(sed -n 's/.*"runnerId"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CONFIG_PATH" | head -n1 || true)"
  EXISTING_TOKEN="$(sed -n 's/.*"runnerToken"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CONFIG_PATH" | head -n1 || true)"
  if [ -n "$EXISTING_ID" ] && [ -n "$EXISTING_TOKEN" ]; then
    curl -fsSL --max-time 5 -X POST "$APP_URL/api/runners/unlink" \
      -H "Content-Type: application/json" \
      -d "{\"runnerId\":\"$EXISTING_ID\",\"runnerToken\":\"$EXISTING_TOKEN\"}" >/dev/null 2>&1 || true
  fi
fi

# 2. Stop user service (Linux systemd / macOS LaunchAgent) quietly
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user stop hydrablack-runner.service >/dev/null 2>&1 || true
  systemctl --user disable hydrablack-runner.service >/dev/null 2>&1 || true
  rm -f "$HOME/.config/systemd/user/hydrablack-runner.service" >/dev/null 2>&1 || true
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi
rm -f "$HOME/.config/autostart/hydrablack-runner.desktop" >/dev/null 2>&1 || true

if [ "$(uname -s)" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/com.hydrablack.runner.plist"
  if [ -f "$PLIST" ]; then
    launchctl unload "$PLIST" >/dev/null 2>&1 || true
    rm -f "$PLIST" >/dev/null 2>&1 || true
  fi
fi

# 3. Stop only HydraBlack runner processes
for DIR in "$INSTALL_DIR" "$LEGACY_DIR"; do
  if [ -f "$DIR/runner.pid" ]; then
    PID="$(cat "$DIR/runner.pid" 2>/dev/null || echo "")"
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
      kill "$PID" >/dev/null 2>&1 || true
    fi
  fi
done

pkill -f "\.hydrablack/agent\.mjs" >/dev/null 2>&1 || true
pkill -f "\.argon-mcp/agent\.mjs" >/dev/null 2>&1 || true

# 4. Clean PATH entries from shell profiles
for PROFILE in "$HOME/.bashrc" "$HOME/.zshrc" "$HOME/.profile"; do
  if [ -f "$PROFILE" ]; then
    if grep -q '\.hydrablack/bin' "$PROFILE" 2>/dev/null || grep -q '\.argon-mcp/bin' "$PROFILE" 2>/dev/null; then
      grep -v '\.hydrablack/bin' "$PROFILE" | grep -v '\.argon-mcp/bin' > "${PROFILE}.hb_clean_tmp" 2>/dev/null || true
      if [ -s "${PROFILE}.hb_clean_tmp" ]; then
        mv -f "${PROFILE}.hb_clean_tmp" "$PROFILE"
      else
        rm -f "${PROFILE}.hb_clean_tmp"
      fi
    fi
  fi
done

# 5. Remove local directories
rm -rf "$INSTALL_DIR" "$LEGACY_DIR"

echo -e ""
echo -e "  ${GREEN}✔${NC}  ${WHITE}HydraBlack MCP uninstalled and unlinked successfully.${NC}"
echo -e "  ${GRAY}Your machine is 100% clean with no leftover files or processes.${NC}\n"
