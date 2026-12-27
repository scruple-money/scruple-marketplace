# Deploying Scruple Marketplace (Proxmox LXC + Cloudflare Tunnel)

Scruple Marketplace runs as a single **strictly non-custodial** Node.js process that serves:
- The built React marketplace SPA (`packages/client/dist`) with dynamic Open Graph `<meta>` injection
- The Nostr WebSocket relay (`/ws` and `/`) with public reads, NIP-42 authenticated writes, NIP-50 FTS5 search, and strict `kind: 1059` recipient isolation
- NIP-11 relay metadata (`Accept: application/nostr+json`)
- The Blossom media server (`/media/*`, BUD-01/02/11/12)
- The read-only L1 chain verification API (`/api/*`)

It is exposed exclusively through a **Cloudflare Tunnel** at `https://marketplace.scruple.money` and binds only to `127.0.0.1:3001` inside the container.

> **Zero Custody Security Posture:** Unlike a paid-admission relay, Scruple Marketplace holds **zero private keys, zero Scruple wallets, zero eCash mnemonics, and zero user funds** on the server. All L1 and SIP-0002 eCash payments settle strictly peer-to-peer between buyers and merchants.

---

## Recommended Container Layout

| Item | Value |
| --- | --- |
| Proxmox host | `PROXMOX_HOST` (e.g. `root@proxmox.local`, SSH as `root`) |
| Container | Debian 12 LXC (e.g. CT 305 `scruple-marketplace`), 2 cores / 2 GB RAM / 16 GB disk |
| Runtime | Node.js 26 (`node:sqlite` built-in, no native build toolchain required) |
| App checkout | `/opt/scruple-marketplace` (built in place via `npm ci && npm run build`) |
| Systemd unit | `/etc/systemd/system/scruple-marketplace.service` (`127.0.0.1:3001`, dedicated `scruple-marketplace` user) |
| Runtime config | `/etc/scruple-marketplace/scruple-marketplace.env` (`root:scruple-marketplace`, mode `0640`) |
| SQLite database | `/var/lib/scruple-marketplace/scruple-marketplace.sqlite` (WAL mode, service-user owned) |
| Blossom media | `/var/lib/scruple-marketplace/blossom` (SHA-256 sharded blobs, service-user owned) |
| L1 chain backend | `explorer` on Scruple **mainnet** via `https://explorer.scruple.money` (or optional local `rpc`) |
| Default eCash mint | `https://scruple.grownostr.org` (advertised in `/api/config` only; server never touches tokens) |
| Tunnel | Cloudflare Tunnel (`cloudflared`) routing `marketplace.scruple.money` → `http://127.0.0.1:3001` |

---

## Initial Provisioning (One-Time Setup Inside LXC)

1. **Create the dedicated unprivileged service user and state directories:**
   ```bash
   useradd --system --home-dir /var/lib/scruple-marketplace --shell /usr/sbin/nologin scruple-marketplace
   install -d -o root -g scruple-marketplace -m 0750 /etc/scruple-marketplace
   install -d -o scruple-marketplace -g scruple-marketplace -m 0750 /var/lib/scruple-marketplace
   install -d -o scruple-marketplace -g scruple-marketplace -m 0750 /var/lib/scruple-marketplace/blossom
   ```

2. **Install Node.js 26 (`>= 22.5`) and clone the repository:**
   ```bash
   git clone https://github.com/scruple-money/scruple-marketplace.git /opt/scruple-marketplace
   cd /opt/scruple-marketplace
   npm ci
   npm run build
   ```

3. **Create `/etc/scruple-marketplace/scruple-marketplace.env` (`root:scruple-marketplace`, `0640`):**
   ```env
   NODE_ENV=production
   HOST=127.0.0.1
   PORT=3001
   DATABASE_PATH=/var/lib/scruple-marketplace/scruple-marketplace.sqlite
   PUBLIC_URL=https://marketplace.scruple.money
   CORS_ORIGIN=https://marketplace.scruple.money

   # Nostr Relay
   RELAY_PUBLIC_URL=wss://marketplace.scruple.money/ws
   RELAY_ADDITIONAL_URLS=wss://marketplace.scruple.money
   RELAY_NAME=Scruple Marketplace
   RELAY_DESCRIPTION=Non-custodial Nostr marketplace relay for physical goods and fixed digital services settled in Scruple (XSL / ℈).
   REQUIRE_NIP70=false
   RELAY_RATE_LIMIT_PER_MIN=60
   AUTH_WINDOW_SECONDS=600
   # Admin Nostr Auth, Pre-Moderation & Personal Agent MCP (`/mcp`)
   # Set at least one hex pubkey or npub1... to unlock `/admin` in production!
   ADMIN_PUBKEYS=
   ADMIN_NPUBS=
   # Optional HMAC secret for scruple_mkt_session cookies (auto-generated in SQLite if unset)
   SESSION_SECRET=
   # Optional static bootstrap agent API key (prefer minting scoped smk_... keys in /admin)
   MODERATION_API_KEY=
   LISTINGS_REQUIRE_APPROVAL=true
   STALLS_REQUIRE_APPROVAL=false
   REVIEWS_REQUIRE_APPROVAL=false
   BLOCKED_PUBKEYS=
   WRITE_ALLOWLIST_PUBKEYS=

   # Read-Only Scruple L1 Chain Verifier (zero custody)
   SCRUPLE_NETWORK=mainnet
   SCRUPLE_CHAIN_BACKEND=explorer
   SCRUPLE_EXPLORER_URL=https://explorer.scruple.money
   DEFAULT_ECASH_MINTS=https://scruple.grownostr.org

   # Blossom Media Server
   BLOSSOM_ENABLED=true
   BLOSSOM_MOUNT_PATH=/media
   BLOSSOM_STORAGE_DIR=/var/lib/scruple-marketplace/blossom
   BLOSSOM_PUBLIC_URL=https://marketplace.scruple.money/media
   BLOSSOM_MAX_UPLOAD_BYTES=10485760
   ```
   ```bash
   chown root:scruple-marketplace /etc/scruple-marketplace/scruple-marketplace.env
   chmod 0640 /etc/scruple-marketplace/scruple-marketplace.env
   ```

4. **Install and enable the systemd service:**
   ```bash
   cp /opt/scruple-marketplace/deploy/scruple-marketplace.service /etc/systemd/system/scruple-marketplace.service
   systemctl daemon-reload
   systemctl enable --now scruple-marketplace
   ```

5. **Configure Cloudflare Tunnel (`cloudflared`):**
   - Create a tunnel in Cloudflare Zero Trust pointing `marketplace.scruple.money` → `http://127.0.0.1:3001`.
   - Cloudflare automatically supports WebSocket upgrades (`/ws` and `/`) and sets `X-Forwarded-Proto` / `X-Forwarded-Host`.
   - Verify DNS CNAME (`marketplace.scruple.money` → `<tunnel-id>.cfargotunnel.com`, proxied).

---

## Redeploying Updates

```bash
PROXMOX_HOST=root@proxmox.local CTID=305 bash deploy/redeploy.sh
```

Override `PROXMOX_HOST`, `CTID`, or `PUBLIC_DOMAIN` as needed. `deploy/redeploy.sh` fetches `origin/main`, installs dependencies with `npm ci`, builds all workspace packages, ensures state directory permissions, restarts `scruple-marketplace.service`, and verifies `/api/health`, `/api/config`, NIP-11, and `/media`.

---

## Day-2 Operations & Backups

```bash
# Check service & tunnel health from Proxmox host
pct exec 305 -- systemctl status scruple-marketplace cloudflared
pct exec 305 -- journalctl -u scruple-marketplace -f

# Verify HTTP API, NIP-11, and Blossom
pct exec 305 -- curl -fsS http://127.0.0.1:3001/api/health | jq .
pct exec 305 -- curl -fsS http://127.0.0.1:3001/api/config | jq '{relayUrl, blossomUrl, scrupleNetwork, defaultEcashMints, devMode}'
pct exec 305 -- curl -fsS -H 'Accept: application/nostr+json' http://127.0.0.1:3001/ | jq .
pct exec 305 -- curl -fsS http://127.0.0.1:3001/media | jq .

# Consistent online SQLite backup (WAL-safe) + Blossom media sync
pct exec 305 -- sqlite3 /var/lib/scruple-marketplace/scruple-marketplace.sqlite \
  ".backup '/tmp/scruple-marketplace-backup.sqlite'"
```

### Connecting Personal Moderation Agents via Streamable HTTP MCP (`/mcp`)

1. Ensure `ADMIN_PUBKEYS` or `ADMIN_NPUBS` is set in `/etc/scruple-marketplace/scruple-marketplace.env` and restart `scruple-marketplace`.
2. Sign in with your admin Nostr key at `https://marketplace.scruple.money/admin` → **Agent MCP & API Keys**, and mint a scoped `smk_…` key with `mcp:access` plus the moderation scopes you want to delegate.
3. Configure your MCP client (Claude Code, Cursor, OpenClaw, etc.):

```json
{
  "mcpServers": {
    "scruple-marketplace": {
      "type": "http",
      "url": "https://marketplace.scruple.money/mcp",
      "headers": {
        "Authorization": "Bearer smk_YOUR_AGENT_API_KEY"
      }
    }
  }
}
```

Verify the MCP endpoint is reachable:

```bash
curl -sS -X POST https://marketplace.scruple.money/mcp \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer smk_YOUR_AGENT_API_KEY' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"ops-check","version":"1.0"}}}' | jq .
```

### Optional: Switching L1 Verification to a Local Scruple Full Node (`rpc`)

To verify L1 transactions directly against a local Scruple full node instead of `explorer.scruple.money`, update `/etc/scruple-marketplace/scruple-marketplace.env`:

```env
SCRUPLE_CHAIN_BACKEND=rpc
SCRUPLE_RPC_URL=http://127.0.0.1:18332
SCRUPLE_COOKIE_FILE=/var/lib/scruple/.cookie
```

Then restart `scruple-marketplace.service`. The server dynamically re-reads `.cookie` on 401/403 so node restarts require zero manual intervention.
