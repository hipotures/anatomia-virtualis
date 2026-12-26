#!/usr/bin/env bash
# Launch a local HTTPS reverse proxy in front of av-server (127.0.0.1:8080)
# so Meta Quest 3 Browser can access Anatomia Virtualis over a WebXR secure context.
# av-server remains strictly bound to 127.0.0.1 and is never exposed unencrypted on the LAN.
set -euo pipefail

UPSTREAM="${AV_UPSTREAM:-127.0.0.1:8080}"
LISTEN_PORT="${AV_HTTPS_PORT:-8443}"
CERT_FILE="${AV_TLS_CERT:-}"
KEY_FILE="${AV_TLS_KEY:-}"

detect_lan_ip() {
  if [[ -n "${AV_HTTPS_HOST:-}" ]]; then
    echo "$AV_HTTPS_HOST"
    return
  fi
  if [[ $# -ge 1 && -n "${1:-}" ]]; then
    echo "$1"
    return
  fi
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}')"
  fi
  if [[ -z "$ip" ]] && command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  fi
  echo "${ip:-127.0.0.1}"
}

LAN_HOST="$(detect_lan_ip "${1:-}")"

if command -v caddy >/dev/null 2>&1; then
  if [[ -n "$CERT_FILE" && -n "$KEY_FILE" ]]; then
    echo "Starting Caddy HTTPS reverse proxy (custom TLS cert):"
    echo "  Quest 3 / LAN : https://${LAN_HOST}:${LISTEN_PORT}"
    echo "  Local desktop : https://localhost:${LISTEN_PORT}"
    echo "  Upstream      : http://${UPSTREAM}"
    exec caddy run --adapter caddyfile --config - <<EOF
{
	admin off
	auto_https disable_redirects
}

https://:${LISTEN_PORT} {
	tls ${CERT_FILE} ${KEY_FILE}
	reverse_proxy ${UPSTREAM} {
		flush_interval -1
	}
}
EOF
  else
    SITES="https://localhost:${LISTEN_PORT}, https://127.0.0.1:${LISTEN_PORT}"
    if [[ "$LAN_HOST" != "127.0.0.1" && "$LAN_HOST" != "localhost" ]]; then
      SITES="https://${LAN_HOST}:${LISTEN_PORT}, ${SITES}"
    fi
    echo "Starting Caddy HTTPS reverse proxy (internal local CA):"
    echo "  Quest 3 / LAN : https://${LAN_HOST}:${LISTEN_PORT}"
    echo "  Local desktop : https://localhost:${LISTEN_PORT}"
    echo "  Upstream      : http://${UPSTREAM}"
    echo "  Note: First visit in Meta Quest Browser will prompt to accept the self-signed local CA cert."
    exec caddy run --adapter caddyfile --config - <<EOF
{
	admin off
	auto_https disable_redirects
	skip_install_trust
}

${SITES} {
	tls internal
	reverse_proxy ${UPSTREAM} {
		flush_interval -1
	}
}
EOF
  fi
fi

cat <<'MSG'
Caddy is not installed. To serve Anatomia Virtualis over HTTPS for Meta Quest 3 WebXR:

Option A (recommended — Caddy with local CA or mkcert):
  1. Install Caddy (and optionally mkcert).
  2. Run:  ./scripts/run-https-proxy.sh [optional-lan-ip-or-hostname]
     Or with mkcert:
       mkcert <your-lan-ip> localhost
       AV_TLS_CERT=<ip>.pem AV_TLS_KEY=<ip>-key.pem ./scripts/run-https-proxy.sh

Option B (Tailscale / Cloudflare Tunnel / existing Nginx TLS reverse proxy):
  Proxy https://<host> -> http://127.0.0.1:8080
  Keep av-server bound to 127.0.0.1:8080 only.
MSG
exit 1
