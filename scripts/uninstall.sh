#!/usr/bin/env bash
# Removes the HangoutVR systemd service and firewall rules.
# Keeps uploads/, data/ and certs/ unless --purge is given.
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8443}"
HTTP_PORT="${HTTP_PORT:-8080}"
PURGE=0
[[ "${1:-}" == "--purge" ]] && PURGE=1

if [[ $EUID -eq 0 ]]; then SUDO=""; else SUDO="sudo"; fi
say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }

if command -v systemctl >/dev/null && [[ -f /etc/systemd/system/hangoutvr.service ]]; then
  say "Stopping and removing systemd service"
  $SUDO systemctl disable --now hangoutvr 2>/dev/null || true
  $SUDO rm -f /etc/systemd/system/hangoutvr.service
  $SUDO systemctl daemon-reload
else
  say "No systemd service installed"
fi

if command -v ufw >/dev/null && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
  say "Removing ufw rules"
  $SUDO ufw delete allow "$PORT/tcp" >/dev/null 2>&1 || true
  $SUDO ufw delete allow "$HTTP_PORT/tcp" >/dev/null 2>&1 || true
elif command -v firewall-cmd >/dev/null && $SUDO firewall-cmd --state >/dev/null 2>&1; then
  say "Removing firewalld rules"
  $SUDO firewall-cmd --permanent --remove-port="$PORT/tcp" >/dev/null 2>&1 || true
  $SUDO firewall-cmd --permanent --remove-port="$HTTP_PORT/tcp" >/dev/null 2>&1 || true
  $SUDO firewall-cmd --reload >/dev/null 2>&1 || true
fi

if [[ $PURGE == 1 ]]; then
  say "Purging uploads/, data/, certs/ and node_modules/ in $APP_DIR"
  rm -rf "$APP_DIR/uploads" "$APP_DIR/data" "$APP_DIR/certs" "$APP_DIR/node_modules"
else
  say "Kept uploads/, data/ and certs/ (use --purge to delete them)"
fi
say "Uninstalled. The code in $APP_DIR is untouched."
