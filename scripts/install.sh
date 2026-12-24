#!/usr/bin/env bash
# Hangout installer for a spare Linux laptop (Debian/Ubuntu/Mint, Fedora, Arch).
# Idempotent: safe to run again after pulling updates.
#
#   ./scripts/install.sh              # interactive
#   ./scripts/install.sh --yes        # accept all defaults (firewall + service)
#   ./scripts/install.sh --no-service --no-firewall
#   ./scripts/install.sh --tunnel     # also create a public link (Cloudflare quick tunnel); --no-tunnel to turn it off
#
# Env: PORT (default 8443), HTTP_PORT (default 8080)
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8443}"
HTTP_PORT="${HTTP_PORT:-8080}"
ASSUME_YES=0
DO_SERVICE=ask
DO_FIREWALL=ask
DO_TUNNEL=ask

for arg in "$@"; do
  case "$arg" in
    -y|--yes) ASSUME_YES=1 ;;
    --no-service) DO_SERVICE=no ;;
    --service) DO_SERVICE=yes ;;
    --no-firewall) DO_FIREWALL=no ;;
    --firewall) DO_FIREWALL=yes ;;
    --tunnel) DO_TUNNEL=yes ;;
    --no-tunnel) DO_TUNNEL=no ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

say()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }

ask() { # ask "question" -> 0 for yes
  local q="$1"
  if [[ $ASSUME_YES == 1 ]]; then return 0; fi
  if [[ ! -t 0 ]]; then return 0; fi
  read -r -p "$q [Y/n] " ans || true
  [[ -z "$ans" || "$ans" =~ ^[Yy] ]]
}

ask_no() { # ask_no "question" -> 0 only for an explicit yes (default No, also with --yes)
  local q="$1"
  if [[ ! -t 0 ]]; then return 1; fi
  read -r -p "$q [y/N] " ans || true
  [[ "$ans" =~ ^[Yy] ]]
}

# Who should own/run the service: the human who invoked the script, even through sudo.
RUN_USER="${SUDO_USER:-$(id -un)}"
[[ "$RUN_USER" == "root" ]] && warn "Running the service as root. Consider running this script as your normal user instead."
RUN_GROUP="$(id -gn "$RUN_USER")"

if [[ $EUID -eq 0 ]]; then SUDO=""; else
  command -v sudo >/dev/null || die "sudo is required (or run as root)"
  SUDO="sudo"
fi

as_user() { # run a command as RUN_USER
  if [[ "$(id -un)" == "$RUN_USER" ]]; then "$@"; else $SUDO -u "$RUN_USER" -H "$@"; fi
}

detect_pm() {
  if command -v apt-get >/dev/null; then echo apt
  elif command -v dnf >/dev/null; then echo dnf
  elif command -v yum >/dev/null; then echo yum
  elif command -v pacman >/dev/null; then echo pacman
  elif command -v zypper >/dev/null; then echo zypper
  else echo unknown; fi
}
PM="$(detect_pm)"

node_major() {
  command -v node >/dev/null || { echo 0; return; }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

install_node() {
  say "Installing Node.js 20+ (package manager: $PM)"
  case "$PM" in
    apt)
      $SUDO apt-get update -y
      $SUDO apt-get install -y ca-certificates curl gnupg
      # Distro nodejs is often too old on Debian/Ubuntu LTS; use NodeSource 22.x.
      curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO -E bash -
      $SUDO apt-get install -y nodejs
      ;;
    dnf|yum)
      # Fedora ships recent Node; try the distro first, fall back to NodeSource.
      $SUDO "$PM" install -y nodejs npm || true
      if (( $(node_major) < 20 )); then
        curl -fsSL https://rpm.nodesource.com/setup_22.x | $SUDO -E bash -
        $SUDO "$PM" install -y nodejs
      fi
      ;;
    pacman) $SUDO pacman -Sy --noconfirm --needed nodejs npm ;;
    zypper) $SUDO zypper --non-interactive install nodejs22 npm22 || $SUDO zypper --non-interactive install nodejs npm ;;
    *) die "Unknown package manager. Install Node.js 20+ yourself (https://nodejs.org) and re-run." ;;
  esac
}

# 1. Node.js
if (( $(node_major) >= 20 )); then
  say "Node.js $(node -v) found"
else
  [[ $(node_major) -gt 0 ]] && warn "Node.js $(node -v) is too old (need 20+)"
  install_node
  (( $(node_major) >= 20 )) || die "Node.js 20+ still not available (found: $(node -v 2>/dev/null || echo none))"
  say "Node.js $(node -v) installed"
fi
NODE_BIN="$(command -v node)"
command -v openssl >/dev/null || warn "openssl not found (only needed for scripts/gen-cert.sh; the server generates certs itself)"

# 2. Dependencies
say "Installing npm dependencies in $APP_DIR"
cd "$APP_DIR"
if [[ "$(stat -c %U "$APP_DIR")" != "$RUN_USER" ]]; then
  warn "$APP_DIR is not owned by $RUN_USER; fixing ownership so the service can write uploads/, data/ and certs/"
  $SUDO chown -R "$RUN_USER:$RUN_GROUP" "$APP_DIR"
fi
if [[ -f package-lock.json ]]; then
  as_user npm ci --omit=dev --no-audit --no-fund || as_user npm install --omit=dev --no-audit --no-fund
else
  as_user npm install --omit=dev --no-audit --no-fund
fi
as_user mkdir -p uploads/avatars uploads/maps data certs

# 3. Firewall
open_firewall() {
  if command -v ufw >/dev/null && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
    say "Opening ports $PORT and $HTTP_PORT in ufw"
    $SUDO ufw allow "$PORT/tcp" comment 'Hangout HTTPS' >/dev/null
    $SUDO ufw allow "$HTTP_PORT/tcp" comment 'Hangout HTTP' >/dev/null
  elif command -v firewall-cmd >/dev/null && $SUDO firewall-cmd --state >/dev/null 2>&1; then
    say "Opening ports $PORT and $HTTP_PORT in firewalld"
    $SUDO firewall-cmd --permanent --add-port="$PORT/tcp" >/dev/null
    $SUDO firewall-cmd --permanent --add-port="$HTTP_PORT/tcp" >/dev/null
    $SUDO firewall-cmd --reload >/dev/null
  else
    say "No active ufw/firewalld found; skipping firewall step"
  fi
}
if [[ $DO_FIREWALL == yes ]] || { [[ $DO_FIREWALL == ask ]] && ask "Open TCP ports $PORT and $HTTP_PORT in the firewall (if one is active)?"; }; then
  open_firewall
fi

# 4. Optional public link (Cloudflare quick tunnel). See docs/SHARING.md.
ENV_FILE=/etc/default/hangout
set_env_var() { # set_env_var KEY VALUE  -> writes KEY=VALUE into $ENV_FILE (replacing an old line)
  local key="$1" val="$2"
  $SUDO touch "$ENV_FILE"
  $SUDO sed -i "/^${key}=/d" "$ENV_FILE"
  echo "${key}=${val}" | $SUDO tee -a "$ENV_FILE" >/dev/null
}
install_cloudflared() {
  if command -v cloudflared >/dev/null; then say "cloudflared $(cloudflared --version 2>/dev/null | head -1) found"; return 0; fi
  if [[ $PM == apt ]]; then
    say "Installing cloudflared from Cloudflare's apt repository (pkg.cloudflare.com)"
    $SUDO apt-get install -y curl ca-certificates
    $SUDO mkdir -p --mode=0755 /usr/share/keyrings
    curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | $SUDO tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
    echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
      | $SUDO tee /etc/apt/sources.list.d/cloudflared.list >/dev/null
    $SUDO apt-get update -y && $SUDO apt-get install -y cloudflared
  else
    warn "Automatic cloudflared install is only set up for Debian/Ubuntu. Install it yourself:"
    warn "  Fedora/RHEL: sudo dnf install cloudflared   (after adding https://pkg.cloudflare.com/cloudflared.repo)"
    warn "  Arch:        sudo pacman -S cloudflared"
    warn "  Any distro:  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
    warn "Then run: sudo systemctl restart hangout"
    return 1
  fi
  command -v cloudflared >/dev/null
}
if [[ $DO_TUNNEL == yes ]] || { [[ $DO_TUNNEL == ask ]] && ask_no "Create a public link with Cloudflare quick tunnel? (friends outside your Wi-Fi can join; the link changes on every restart)"; }; then
  install_cloudflared || warn "cloudflared is not installed yet; the server runs LAN-only until it is."
  set_env_var TUNNEL 1
  say "TUNNEL=1 written to $ENV_FILE"
  TUNNEL_ON=1
elif [[ $DO_TUNNEL == no ]]; then
  if [[ -f $ENV_FILE ]]; then set_env_var TUNNEL 0; say "TUNNEL=0 written to $ENV_FILE (public link off)"; fi
fi

# 5. systemd service
install_service() {
  command -v systemctl >/dev/null || { warn "systemd not found; start manually with: npm start"; return; }
  say "Installing systemd service hangout (runs as $RUN_USER)"
  local tmp; tmp="$(mktemp)"
  sed -e "s|@USER@|$RUN_USER|g" -e "s|@GROUP@|$RUN_GROUP|g" -e "s|@APP_DIR@|$APP_DIR|g" \
      -e "s|@NODE@|$NODE_BIN|g" -e "s|@PORT@|$PORT|g" -e "s|@HTTP_PORT@|$HTTP_PORT|g" \
      "$APP_DIR/scripts/hangout.service" > "$tmp"
  $SUDO install -m 0644 "$tmp" /etc/systemd/system/hangout.service
  rm -f "$tmp"
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable hangout >/dev/null 2>&1
  $SUDO systemctl restart hangout
  sleep 2
  if $SUDO systemctl is-active --quiet hangout; then
    say "Service is running. Logs: journalctl -u hangout -f"
    $SUDO journalctl -u hangout -n 30 --no-pager -o cat 2>/dev/null | sed -n '/Hangout is running/,/└/p' || true
  else
    warn "Service failed to start. Check: journalctl -u hangout -e"
  fi
}
if [[ $DO_SERVICE == yes ]] || { [[ $DO_SERVICE == ask ]] && ask "Install and start the systemd service (starts on boot)?"; }; then
  install_service
else
  say "Skipping service. Start manually with: cd $APP_DIR && npm start"
fi

IPS="$(hostname -I 2>/dev/null || true)"
echo
say "Done. Friends on the same Wi-Fi can open:"
for ip in $IPS; do [[ "$ip" == *.* ]] && echo "      https://$ip:$PORT"; done
echo "    (accept the self-signed certificate warning once; it's needed for microphones)"
if [[ ${TUNNEL_ON:-0} == 1 ]]; then
  echo
  say "Public link (for friends anywhere; it changes on every restart):"
  sleep 5
  if [[ -s "$APP_DIR/data/share-url.txt" ]]; then echo "      $(cat "$APP_DIR/data/share-url.txt")"; fi
  echo "    See the current link any time with:"
  echo "      cat $APP_DIR/data/share-url.txt"
  echo "      journalctl -u hangout | grep trycloudflare | tail -1"
  echo "    Or click the 🔗 Invite button in the game. Permanent link: docs/SHARING.md"
fi
echo
echo "Tip: to keep the laptop running with the lid closed, set HandleLidSwitch=ignore in"
echo "     /etc/systemd/logind.conf and run: sudo systemctl restart systemd-logind  (see README)"
