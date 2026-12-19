#!/usr/bin/env bash
# Manual fallback: generate a self-signed TLS cert with openssl into certs/.
# The server normally does this by itself on startup; use this only if that fails.
# SANs: localhost, 127.0.0.1, the hostname and every LAN IPv4 address (plus any extra args).
#   ./scripts/gen-cert.sh [extra-dns-or-ip ...]
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${CERTS_DIR:-$APP_DIR/certs}"
mkdir -p "$OUT"
command -v openssl >/dev/null || { echo "openssl is not installed" >&2; exit 1; }

HOST="$(hostname)"
SAN="DNS:localhost,DNS:$HOST,DNS:$HOST.local,IP:127.0.0.1"
for ip in $(hostname -I 2>/dev/null || ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1); do
  [[ "$ip" == *.* ]] && SAN="$SAN,IP:$ip"
done
for extra in "$@"; do
  if [[ "$extra" =~ ^[0-9.]+$ ]]; then SAN="$SAN,IP:$extra"; else SAN="$SAN,DNS:$extra"; fi
done

openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 820 \
  -keyout "$OUT/key.pem" -out "$OUT/cert.pem" \
  -subj "/CN=$HOST/O=HangoutVR self-signed" \
  -addext "subjectAltName=$SAN" -addext "extendedKeyUsage=serverAuth" 2>/dev/null
chmod 600 "$OUT/key.pem"
echo "Wrote $OUT/cert.pem and $OUT/key.pem"
echo "SANs: $SAN"
echo
echo "Note: the server checks the SANs at startup and regenerates its own cert if the"
echo "laptop's IPs no longer match. To pin this cert instead, start with:"
echo "  TLS_CERT=$OUT/cert.pem TLS_KEY=$OUT/key.pem npm start"
