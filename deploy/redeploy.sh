#!/usr/bin/env bash
# Redeploy Scruple Marketplace to a Proxmox LXC container.
# Strictly non-custodial: zero wallet keys, zero escrow state, read-only L1 verification.
set -euo pipefail

HOST="${PROXMOX_HOST:?Set PROXMOX_HOST (e.g. PROXMOX_HOST=root@proxmox.local)}"
CTID="${CTID:-305}"
PUBLIC_DOMAIN="${PUBLIC_DOMAIN:-marketplace.scruple.money}"

ssh "$HOST" "pct exec $CTID -- env PUBLIC_DOMAIN='$PUBLIC_DOMAIN' bash -s" <<'REMOTE'
set -euo pipefail

APP_DIR=/opt/scruple-marketplace
ENV_FILE=/etc/scruple-marketplace/scruple-marketplace.env
STATE_DIR=/var/lib/scruple-marketplace
BLOSSOM_DIR=/var/lib/scruple-marketplace/blossom
SERVICE_USER=scruple-marketplace

cd "$APP_DIR"
git fetch --depth 1 origin main
git reset --hard origin/main
npm ci
npm run build

# Ensure state & Blossom storage directories exist with strict ownership
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$STATE_DIR"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 "$BLOSSOM_DIR"

# Sync systemd unit if updated
if [ -f "$APP_DIR/deploy/scruple-marketplace.service" ]; then
  install -m 0644 "$APP_DIR/deploy/scruple-marketplace.service" \
    /etc/systemd/system/scruple-marketplace.service
  systemctl daemon-reload
fi

set_env() {
  local key="$1" value="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: $ENV_FILE is missing. Provision /etc/scruple-marketplace/scruple-marketplace.env first (see deploy/lxc/README.md)." >&2
  exit 1
fi

set_env NODE_ENV production
set_env DATABASE_PATH "$STATE_DIR/scruple-marketplace.sqlite"
set_env PUBLIC_URL "https://${PUBLIC_DOMAIN}"
set_env RELAY_PUBLIC_URL "wss://${PUBLIC_DOMAIN}/ws"
set_env BLOSSOM_ENABLED true
set_env BLOSSOM_MOUNT_PATH /media
set_env BLOSSOM_STORAGE_DIR "$BLOSSOM_DIR"
set_env BLOSSOM_PUBLIC_URL "https://${PUBLIC_DOMAIN}/media"
set_env SCRUPLE_NETWORK mainnet
set_env DEFAULT_ECASH_MINTS https://scruple.grownostr.org

chown root:"$SERVICE_USER" "$ENV_FILE"
chmod 0640 "$ENV_FILE"

systemctl restart scruple-marketplace

for _ in $(seq 1 30); do
  curl -fsS http://127.0.0.1:3001/api/health >/dev/null 2>&1 && break
  sleep 1
done

systemctl is-active scruple-marketplace

curl -fsS http://127.0.0.1:3001/api/health | jq -e '.ok == true' >/dev/null
curl -fsS -H 'Accept: application/nostr+json' http://127.0.0.1:3001/ | jq -e '.supported_nips | index(42) != null' >/dev/null
curl -fsS http://127.0.0.1:3001/media >/dev/null
curl -fsS http://127.0.0.1:3001/api/config | jq -e '
  (.scrupleNetwork == "mainnet") and
  (.devMode == false) and
  (.blossomUploadMaxBytes > 0) and
  (.defaultEcashMints | length > 0) and
  (.categories | length >= 12)
' >/dev/null

# Verify dev-only endpoints are strictly forbidden (403) in production
MOCK_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3001/api/dev/mock-tx -H 'Content-Type: application/json' -d '{}')"
if [ "$MOCK_STATUS" != "403" ]; then
  echo "ERROR: Expected /api/dev/mock-tx to return 403 in production, got $MOCK_STATUS" >&2
  exit 1
fi

CLAIM_STATUS="$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3001/api/dev/claim-admin -H 'Content-Type: application/json' -d '{}')"
if [ "$CLAIM_STATUS" != "403" ]; then
  echo "ERROR: Expected /api/dev/claim-admin to return 403 in production, got $CLAIM_STATUS" >&2
  exit 1
fi

MCP_GET_STATUS="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/mcp)"
if [ "$MCP_GET_STATUS" != "405" ]; then
  echo "ERROR: Expected GET /mcp to return 405 Method Not Allowed, got $MCP_GET_STATUS" >&2
  exit 1
fi

echo "Verified health: $(curl -fsS http://127.0.0.1:3001/api/health | jq -c '{ok, scrupleNetwork, relay, blossom, chain}')"
REMOTE

echo "Deployed Scruple Marketplace to CT $CTID (https://${PUBLIC_DOMAIN})"
