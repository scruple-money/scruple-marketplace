# Scruple Marketplace

[![CI](https://github.com/scruple-money/scruple-marketplace/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/scruple-money/scruple-marketplace/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 22.13+](https://img.shields.io/badge/node-22.13%2B-339933.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](tsconfig.base.json)
[![Nostr](https://img.shields.io/badge/Nostr-NIP--01%20%7C%2042%20%7C%2050%20%7C%2059%20%7C%2099-8b5cf6.svg)](docs/architecture.md)
[![Scruple Payments](https://img.shields.io/badge/Scruple-eCash%20%2B%20On--Chain-a83a1e.svg)](https://scruple.money)
[![MCP 2025-03-26](https://img.shields.io/badge/MCP-Streamable%20HTTP%20%2Fmcp-4a5434.svg)](#native-streamable-http-mcp-server-mcp)
[![Non-Custodial](https://img.shields.io/badge/custody-zero%20escrow%20%2F%20non--custodial-17140d.svg)](SECURITY.md)

[Architecture](docs/architecture.md) · [Quickstart](#quickstart-local-development) · [Nostr Protocol](#nostr-protocol-summary) · [Non-Custodial Payments](#non-custodial-payment-flows) · [Moderation & MCP](#native-streamable-http-mcp-server-mcp) · [Deployment](#deployment) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)

**Scruple Marketplace** (`marketplace.scruple.money`) is an open-source, strictly **non-custodial Nostr marketplace** connecting buyers and merchants of physical goods, digital products, and fixed-price services across **30 diverse categories**, settled peer-to-peer with **Scruple eCash** (`xsl-ecash`) and **On-Chain Scruple** (`xsl-l1`, `XSL` / `℈`).

- **Dual-Rail Non-Custodial Payments, Zero Platform Fees, No Address Reuse:** The server holds **no private keys, no user funds, and no wallet state**. Buyers pay merchants directly using either **Scruple eCash** bearer tokens (`scashA…`, default mainnet mint `https://scruple.grownostr.org`) or **On-Chain XSL** (`xsl-l1`). To protect privacy and prevent address reuse, public storefronts and listings **never** publish static Scruple addresses — when a buyer places an on-chain order, they wait for the seller to accept and privately supply a fresh receiving address for that order.
- **30 Diverse Categories & Open-Read Nostr Catalog (`NIP-01 / 09 / 11 / 42 / 50 / 59 / 70 / 99`):** Browse 15 physical goods categories and 15 digital/service categories, run instant full-text search (SQLite FTS5 `NIP-50`), and inspect merchant stalls and reviews with zero paywall and no sign-in required.
- **End-to-End Encrypted Order Workbench (`NIP-59` + `NIP-17`):** Shipping addresses, project briefs, preferred eCash mint URLs, `scashA…` bearer tokens, tracking numbers, and direct messages travel exclusively inside `NIP-59` gift wraps (`kind: 1059`), isolated strictly to `#p == authed_pubkey` on the relay and never indexed into FTS5.
- **Mutually Verified Reputation:** Public `kind: 30403` order completion receipts are strictly privacy-preserving (zero amounts, addresses, or txids) and unlock **Verified Purchase** badges on `kind: 30404` reviews only when both buyer and merchant publish matching receipts.
- **Strict Zero Auto-Posting Pre-Moderation & Native Agent MCP (`/mcp`):** New and edited `kind: 30402` listings are held in `pending` review (`pending-review:`)—invisible to public reads, NIP-50 FTS5 search, live WebSocket fanout, and Open Graph `<meta>` tags—until explicitly approved by a Nostr-authenticated admin (`/admin`), a scoped Bearer API key (`smk_…`), or a personal AI moderation agent over native **Streamable HTTP MCP (2025-03-26)** at `POST /mcp`.
- **Built-In Blossom Media Server (`BUD-01 / 02 / 11 / 12`):** Listing photography, merchant avatars, and storefront banners are served from `/media/*` with SHA-256 content addressing, HTTP Range support, and signed `kind: 24242` uploads.
- **Archival Scruple Visual Identity:** Matches the editorial parchment aesthetic of [`scruple.money`](https://scruple.money) and [`talk.scruple.money`](https://talk.scruple.money) in both Light and Dark themes.

---

## Architecture & Monorepo Layout

Built on **Node.js `>=22.13`** (tested on Node `26.13.1`, using built-in `node:sqlite` `DatabaseSync` in WAL mode + FTS5 — zero native C++ addon compilation), **npm workspaces**, **TypeScript**, **`nostr-tools`**, **`ws`**, and **React 19 + Vite**:

```text
scruple-marketplace/
├── docs/
│   └── architecture.md       # Frozen protocol, relay policy, moderation, API DTOs & SQLite schema
├── packages/
│   ├── shared/               # Browser-safe Nostr schemas, BIP-350 Bech32m, SIP-0002 BLAKE3 eCash, order reducer, reputation & Node-only ./db
│   ├── relay/                # Public-read / NIP-42-write Nostr relay with pre-moderation, strict kind:1059 isolation, NIP-50 FTS5 & NIP-09
│   ├── blossom/              # BUD-01/02/06/11/12 content-addressed media server at /media/* with live ban & admin takedown support
│   ├── server/               # Unified HTTP + WebSocket host: NIP-11, relay, read-only L1 verifier, Admin REST API, Streamable HTTP /mcp, Blossom & SPA
│   └── client/               # Editorial React SPA (Browse, Listing Detail, Storefronts, /sell, /orders, /messages, /admin; NIP-07, NIP-46, local signer)
├── scripts/
│   └── seed-dev.ts           # Deterministic dev seeder (4 merchants, 12 approved + 2 pending listings, 25 Blossom PNG plates, verified receipts & reviews)
├── deploy/
│   ├── lxc/README.md         # Proxmox LXC + Cloudflare Tunnel self-hosting guide
│   ├── scruple-marketplace.service
│   └── redeploy.sh
└── .github/
    └── workflows/ci.yml      # Matrix Node 22/24 CI (audit, typecheck, build, browser-safety, tests, seeder smoke)
```

---

## Quickstart (Local Development)

Requirements: **Node.js `>= 22.13`** (tested on `v26.13.1`) and **npm `>= 10`**.

```bash
# 1. Clone the repository
git clone https://github.com/scruple-money/scruple-marketplace.git
cd scruple-marketplace

# 2. Install workspace dependencies
npm ci

# 3. Copy sample environment configuration
cp .env.example .env
# Optional: for offline L1 verification testing, set SCRUPLE_CHAIN_BACKEND=mock in .env

# 4. Build backend packages (shared -> relay & blossom -> server)
npm run build:backend

# 5. Seed demo merchants, 12 approved + 2 pending listings, Blossom thumbnails, verified orders & reviews
npm run seed

# 6. Start the unified server (:3001) and Vite dev client (:5173) in separate terminals
npm run dev:server
npm run dev:client
```

Open **http://localhost:5173** in your browser:
1. Browse and search the seeded catalog immediately without signing in.
2. Sign in via a **NIP-07** browser extension (`window.nostr`), a **NIP-46 `bunker://`** remote signer, or generate an instant **Local Session Keypair** right in the Auth modal.
3. Place a private encrypted order (`kind: 1420` inside `kind: 1059`), settle directly with **Scruple eCash**, or submit a storefront (`kind: 30017`) and listing (`kind: 30402`) from `/sell`.
4. Open **`/admin`** (in local dev with `ADMIN_PUBKEYS` unset, click **Claim Local Admin Access**) to review the moderation queue, approve/reject submissions, and mint scoped `smk_…` agent keys for `/mcp`.

> **Offline L1 Mock Testing:** When `NODE_ENV !== 'production'` and `SCRUPLE_CHAIN_BACKEND=mock`, you can register deterministic simulated L1 transactions via `POST /api/dev/mock-tx` and verify them via `GET /api/chain/tx/:txid` or `GET /api/chain/address/:address`. Both `/api/dev/mock-tx` and `/api/dev/claim-admin` unconditionally return `403` in production.

---

## Nostr Protocol Summary

| Kind | Name | Scope & Visibility | Purpose |
| --- | --- | --- | --- |
| `0` | Profile Metadata | Replaceable, Public | Merchant & buyer Nostr profiles |
| `5` | Deletion (NIP-09) | Regular, Public | Author-verified deletion by `e` and `a` tags |
| `13` / `14` | Seal / Private DM | NIP-59 / NIP-17 | Encrypted direct messages |
| `1059` | Gift Wrap | **Private (`#p == authed_pubkey`)** | Outer ephemeral-key wrap for orders & DMs; never indexed in FTS5 or moderation views |
| `1420` | Order Step Rumor | **Private (inside `1059`)** | Structured 9-step order state machine (`order_created` → `order_completed`) |
| `22242` | Relay Auth | Ephemeral (NIP-42) | Required for all writes and reading `kind: 1059` |
| `24242` | Blossom Auth | Ephemeral (BUD-11) | Signed media upload & deletion authorization |
| `27235` | HTTP Auth | Ephemeral (NIP-98) | Zero-password admin & merchant HTTP session verification |
| `30017` | Merchant Stall | Addressable (`d`), Public | Storefront info, policies, accepted payment rails (`xsl-ecash`, `xsl-l1`) & eCash mints (no static `xsl_address`) |
| `30402` | Listing (NIP-99) | Addressable (`d`), **Pre-Moderated** | Physical goods, digital products & fixed services across 30 categories priced in exact `price_grains` (`xsl-ecash`, `xsl-l1`; no static `xsl_address`) |
| `30403` | Order Receipt | Addressable (`d`), Public | Privacy-preserving mutual completion proof (**zero amounts, addresses, or txids**) |
| `30404` | Review / Dispute | Addressable (`d`), Public | 1–5 star rating, sentiment, curated tags & review text |
| `30405` | Review Reply | Addressable (`d`), Public | Merchant public response to a buyer review |

---

## Non-Custodial Payment Flows

Scruple Marketplace settles peer-to-peer in **Scruple eCash** (`xsl-ecash`) and **On-Chain Scruple** (`xsl-l1`) using atomic **grains** (`1 XSL` = `1 ℈` = `100,000,000 grains`):

### 1. Scruple eCash (`xsl-ecash`)
1. **Merchant Accepts Order:** The merchant accepts the encrypted order (`order_accepted`) and confirms their preferred eCash mint URL(s) (default mainnet mint `https://scruple.grownostr.org`, matched by verified SIP-0002 `federation_id` across guardians).
2. **Buyer Sends Bearer Token:** The buyer exports an unconditional bearer `scashA…` token using `scruple-cash send` and sends it encrypted inside the private `payment_sent` step.
3. **Merchant Claims Immediately:** The merchant claims the token directly into their own wallet via QR code or `scruple-cash receive <token>` (swap-on-receipt) and marks payment confirmed.

### 2. On-Chain Scruple (`xsl-l1`) — Per-Order Fresh Address Privacy Flow
1. **Buyer Places Order & Waits for Address:** No static Scruple address is ever published on public storefronts or listings (enforced by both shared validation and the relay write gate). The buyer places an encrypted `xsl-l1` order (`order_created`) and waits for the seller.
2. **Seller Provides Fresh Per-Order Address:** When accepting (`order_accepted`), the seller supplies a fresh, unused Scruple receive address (`paymentAddress`) privately for that order. The client warns locally if the address was already used on another order.
3. **Buyer Pays & Submits Proof:** The buyer scans the BIP-21 payment QR (`scruple:<address>?amount=<xsl>&label=<orderId>`) or pays from their wallet, then submits the 64-character `txid` inside the encrypted `payment_sent` step.
4. **Read-Only On-Chain Verification:** Either party can opt-in verify the transaction via `GET /api/chain/tx/:txid` (checking confirmations, double-spend proofs, and exact output match to the seller's per-order address) before the seller confirms payment and fulfills.

---

## HTTP API Reference (`/api/*`)

### Public & Utility Endpoints
- `GET /api/config` — Public client runtime configuration (relay URL, Blossom URL & limits, Scruple network, default eCash mints, explorer URL, profile relays, 30 marketplace categories, currency constants, live `moderationPolicy`, `mcpEndpoint: "/mcp"`, `adminConfigured`).
- `GET /api/health` — Live relay stats (`connectedClients`, `storedEvents`, `activeListings`), Blossom blob count, and read-only L1 chain reachability/height.
- `GET /api/chain/tx/:txid` — Read-only L1 transaction verification with short TTL caching (5s mempool/unfound, 60s confirmed).
- `GET /api/chain/address/:address` — Read-only Bech32m/legacy address validation and recent received outputs check.
- `POST /api/dev/mock-tx` — Local offline L1 test helper (strictly `403` unless `NODE_ENV !== 'production'` and `SCRUPLE_CHAIN_BACKEND=mock`).

### Zero-Password Nostr Auth & Merchant Submissions
- `POST /api/auth/challenge` (`{ pubkey }`) → `{ challenge, expiresAt }` (5 min TTL, single-use).
- `POST /api/auth/verify` (`{ event }`, signed `kind: 27235` with `["challenge", challenge]`) → sets HMAC-SHA256 `HttpOnly` `scruple_mkt_session` cookie and returns session status (`authenticated`, `pubkey`, `isAdmin`, `scopes`, `policy`, `mcpEndpoint`).
- `GET /api/auth/session` — Inspects `scruple_mkt_session` cookie, `Authorization: Nostr <base64(kind:27235)>` (NIP-98), or `Authorization: Bearer smk_…`.
- `POST /api/auth/logout` — Clears session cookie.
- `POST /api/dev/claim-admin` — Local dev-only admin bootstrap (strictly `403` in `production` or whenever `ADMIN_PUBKEYS` / `ADMIN_NPUBS` is configured).
- `GET /api/submissions/mine` — Returns the authenticated merchant's own listings & stalls across all moderation states (`pending`, `approved`, `rejected`, `removed`) with moderator reasons.

### Admin & Scoped Agent REST API (`/api/admin/*`)

Authenticate with either an Admin Nostr session cookie / NIP-98 `Authorization: Nostr …` header, or a scoped `Authorization: Bearer smk_…` agent key:

| Endpoint | Required Scope | Description |
| --- | --- | --- |
| `GET /api/admin/stats` | `moderation:read` | Live queue, listing, stall, review, merchant, ban, key & Blossom stats |
| `GET /api/admin/queue` | `moderation:read` | Filterable moderation queue (`status`, `kind`/`kinds`, `pubkey`, `search`, `limit`, `offset`) |
| `GET /api/admin/events/:eventId` | `moderation:read` | Inspect event details, author history, audit trail & ban state |
| `POST /api/admin/events/:eventId/approve` | `moderation:write` | Approve, FTS5-index, audit-log, and live-broadcast over WS immediately |
| `POST /api/admin/events/:eventId/reject` | `moderation:write` | Reject with required `{ reason }` (shown to merchant) & purge FTS5 |
| `POST /api/admin/events/:eventId/remove` | `moderation:write` | Remove live listing/event with required `{ reason }` & purge FTS5 |
| `POST /api/admin/events/:eventId/restore` | `moderation:write` | Restore to `approved` or `pending` |
| `GET /api/admin/merchants` | `moderation:read` | Aggregated merchant ledger (stalls, listing statuses, reviews, blobs, bans) |
| `GET /api/admin/blocked` | `moderation:read` | List static + dynamic blocked pubkeys |
| `POST /api/admin/blocked` | `merchants:manage` | Dynamically ban pubkey/npub (`{ pubkey, reason, removeEvents? }`) across Relay & Blossom |
| `DELETE /api/admin/blocked/:pubkey` | `merchants:manage` | Unban dynamically blocked pubkey |
| `GET /api/admin/blobs` | `moderation:read` | Inspect uploaded Blossom media blobs |
| `DELETE /api/admin/blobs/:sha256` | `moderation:write` | Delete Blossom media blob from SQLite & disk |
| `GET /api/admin/audit` | `moderation:read` | Immutable chronological moderation audit log |
| `GET /api/admin/settings` / `PATCH /api/admin/settings` | `moderation:read` / `settings:manage` | Read/update live `ModerationPolicy` toggles |
| `GET / POST / DELETE /api/admin/api-keys` | **Admin Nostr Session / NIP-98 ONLY** | Mint (`smk_…`, shown once, stored as SHA-256) & revoke scoped agent keys (Bearer keys rejected with `403`) |

---

## Native Streamable HTTP MCP Server (`/mcp`)

Scruple Marketplace ships a built-in stateless **Streamable HTTP MCP (`2025-03-26`)** JSON-RPC 2.0 server at `POST /mcp` so personal AI agents can moderate listings, manage merchants, enforce bans, and audit actions with zero custody and zero access to private `kind: 1059` encrypted order messages.

1. Configure your admin Nostr pubkey in `.env` (`ADMIN_PUBKEYS=<hex-or-npub>` or `ADMIN_NPUBS=npub1…`), or set a bootstrap `MODERATION_API_KEY` for headless testing.
2. Open `/admin` → **Agent MCP & API Keys**, mint a scoped `smk_…` key with `mcp:access` plus the permissions your agent needs (`moderation:read`, `moderation:write`, `merchants:manage`, `settings:manage`).
3. Paste the Streamable HTTP MCP config into your agent client:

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

Quick `curl` test:

```bash
curl -sS -X POST https://marketplace.scruple.money/mcp \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer smk_YOUR_AGENT_API_KEY' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"marketplace_list_queue","arguments":{"status":"pending"}}}' | jq .
```

**Exposed MCP Tools (13):** `marketplace_get_stats`, `marketplace_list_queue`, `marketplace_inspect_event`, `marketplace_approve_item`, `marketplace_reject_item`, `marketplace_remove_item`, `marketplace_restore_item`, `marketplace_list_merchants`, `marketplace_ban_pubkey`, `marketplace_unban_pubkey`, `marketplace_delete_media`, `marketplace_get_audit_log`, `marketplace_update_policy`.

**Exposed Read-Only MCP Resources (3):** `marketplace://stats`, `marketplace://policy`, `marketplace://queue/pending`.

Shared links to `/listing/<pubkey>/<slug>` and `/merchant/<pubkey>` automatically receive server-injected Open Graph & Twitter Card `<meta>` tags from SQLite (strictly filtering `moderation_status = 'approved'` so unapproved listings never leak into link previews).

---

## Deployment

Production runs as a single Node.js process bound to `127.0.0.1:3001` behind a TLS-terminating reverse proxy or **Cloudflare Tunnel** (e.g. inside a Debian/Proxmox LXC container) with zero custody and zero wallet secrets on disk. See [`deploy/lxc/README.md`](./deploy/lxc/README.md), [`deploy/scruple-marketplace.service`](./deploy/scruple-marketplace.service), and [`deploy/redeploy.sh`](./deploy/redeploy.sh).

---

## Workspace Scripts

| Command | Description |
| --- | --- |
| `npm run build` | Build all backend packages and bundle the React client |
| `npm run build:backend` | Build `shared`, `relay`, `blossom`, and `server` |
| `npm run dev:server` | Run the unified server with `tsx watch` on `:3001` |
| `npm run dev:client` | Run the Vite dev server on `:5173` (proxying `/api`, `/media`, `/mcp`, `/ws`) |
| `npm run start` | Start the compiled production server (`packages/server/dist/index.js`) |
| `npm run typecheck` | Run TypeScript typechecking across all workspaces |
| `npm test` | Run Vitest suites across all workspaces |
| `npm run seed` | Seed deterministic demo catalog (12 approved + 2 pending listings) & Blossom PNG thumbnails |

---

## Related Scruple Projects

- [`scruple-money/scruple`](https://github.com/scruple-money/scruple) — Reference Scruple (`XSL` / `℈`) full node and wallet
- [`scruple-money/sips`](https://github.com/scruple-money/sips) — Scruple Improvement Proposals (including SIP-0002 Federated eCash)
- [`scruple-money/scruple-mint`](https://github.com/scruple-money/scruple-mint) — Post-quantum SIP-0002 federated eCash mint & `scruple-cash` wallet
- [`scruple-money/scruple-talk`](https://github.com/scruple-money/scruple-talk) — Exclusive Nostr relay & community forum (`talk.scruple.money`)
- [`scruple-money/scruple-pay`](https://github.com/scruple-money/scruple-pay) — Self-hosted Scruple payment processor & hosted checkout

---

## Contributing & Security

- Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) before opening a pull request.
- To report a security vulnerability privately, follow [`SECURITY.md`](./SECURITY.md) — **never** open a public issue for security reports.

---

## License

MIT — see [`LICENSE`](./LICENSE).
