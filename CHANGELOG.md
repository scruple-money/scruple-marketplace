# Changelog

All notable changes to **Scruple Marketplace** (`scruple-money/scruple-marketplace`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Expanded 30-Category Marketplace Taxonomy (`@scruple-marketplace/shared`, `scripts/seed-dev.ts`)**:
  - Expanded `MARKETPLACE_CATEGORIES` from 12 to 30 well-organized categories (15 physical goods + 15 digital products & services) while preserving full backward compatibility for all 12 original slugs.
  - Updated the deterministic dev seeder (`scripts/seed-dev.ts`) to showcase 14 distinct categories across 12 approved and 2 pending listings with 100% jargon-free consumer copy.
- **eCash-Only Settlement Enforcement (`@scruple-marketplace/shared`, `@scruple-marketplace/relay`, `@scruple-marketplace/server`)**:
  - Enforced `SCRUPLE_RAILS = ['xsl-ecash']` exclusively across stall/listing validation, event parsers (rejecting L1-only events), and private order step validation (requiring `rail: 'xsl-ecash'` and unconditional bearer `scashA…` tokens validated via `validateBearerScashToken`).
  - Added relay write-gate enforcement rejecting any `kind: 30402` listing or `kind: 30017` stall containing `["rail", "xsl-l1"]` or any non-eCash rail (`invalid: Scruple Marketplace accepts eCash (xsl-ecash) only`).
  - Updated server SEO metadata (`og-meta.ts`) and NIP-11 relay descriptions to clean, jargon-free Scruple eCash copy.

## [0.1.0] - 2026-12-27

### Added

- **Shared Protocol, Scruple Codecs & SQLite Layer (`@scruple-marketplace/shared`)**:
  - Browser-safe Nostr schemas, validators, builders, and parsers for merchant stalls (`kind: 30017`), NIP-99-compatible physical/digital/service listings (`kind: 30402`), privacy-preserving mutual order receipts (`kind: 30403`), 1–5 star reviews/disputes (`kind: 30404`), and merchant replies (`kind: 30405`).
  - 9-step private encrypted order protocol (`kind: 1420` inside NIP-59 `kind: 1059` gift wraps) with deterministic state-machine reducer (`reduceOrderTimeline`) and causal same-second tie-breaking.
  - Pure-TypeScript BIP-350 Bech32m (`xsl1p…` / `txsl1p…` / `dxsl1p…`) and legacy Scruple L1 address codec, BIP-21 `scruple:` URI builder, and exact `grains` formatter.
  - Complete SIP-0002 `scashA…` post-quantum eCash token decoder/encoder/validator with 4-byte BLAKE3 integrity checksum verification and `scruple-cash` CLI command helpers.
  - Mutually verified purchase reputation engine, 12-category physical + digital/service taxonomy, faceted client search/sorting, and Node 26 `node:sqlite` WAL migrations with FTS5 full-text indexing (`@scruple-marketplace/shared/db`).
- **Dedicated Nostr Marketplace Relay (`@scruple-marketplace/relay`)**:
  - Open public `REQ` browsing and NIP-50 FTS5 full-text search with zero paywall.
  - Mandatory NIP-42 authentication for all `EVENT` writes, author binding, sliding-window rate limits, schema validation, NIP-09 `e`/`a` deletions, NIP-11 relay metadata, and optional NIP-70 enforcement.
  - Strict `kind: 1059` privacy isolation (`#p == authed_pubkey` in SQL and live fanout; never indexed in FTS5 or returned to unauthenticated/unauthorized peers).
  - Strict zero auto-posting pre-moderation (`listingsRequireApproval = true` by default): new listings and substantive edits queue in `pending` (`pending-review:`), remain hidden from public `REQ`, FTS5, live broadcast, and OG tags until approved, and live-broadcast immediately upon approval.
  - Live SQLite `blocked_pubkeys` ban enforcement merged with static config.
- **Blossom Media Server (`@scruple-marketplace/blossom`)**:
  - BUD-01 / BUD-02 / BUD-06 / BUD-11 / BUD-12 content-addressed image/video server at `/media/*` with signed `kind: 24242` uploads/deletes, HTTP Range streaming, ETag caching, live ban checks, and admin blob listing/takedown.
- **Unified Non-Custodial Server, Admin REST API & Native MCP (`@scruple-marketplace/server`)**:
  - Single Node.js HTTP + WebSocket entrypoint hosting the relay, NIP-11, Blossom, built SPA with dynamic Open Graph `<meta>` tags (strictly filtering `moderation_status = 'approved'`), and read-only L1 chain verifier (`/api/chain/tx/:txid`, `/api/chain/address/:address`) supporting `explorer.scruple.money`, local Scruple RPC (`.cookie`), and offline dev mock mode.
  - Zero-password Nostr admin auth (`ADMIN_PUBKEYS` / `ADMIN_NPUBS`) via NIP-98 (`kind: 27235`) + HMAC-SHA256 `HttpOnly` session cookies and scoped Bearer agent keys (`smk_<64-hex>`, SHA-256 hashed at rest).
  - Complete Admin & Agent Moderation REST API (`/api/admin/*`) and merchant submission status endpoint (`/api/submissions/mine`).
  - Built-in stateless **Streamable HTTP MCP (2025-03-26)** server at `POST /mcp` exposing 13 scoped moderation tools and 3 read-only resources for personal AI moderation agents.
- **Editorial Web Client (`@scruple-marketplace/client`)**:
  - Archival parchment Light and warm charcoal Dark themes faithfully matching `scruple.money` and `talk.scruple.money`.
  - NIP-07 browser extension, NIP-46 `bunker://`, and ephemeral local session keypair authentication.
  - Catalog browse & faceted search (`/`), Listing detail with stamped purchase receipt & verified reviews (`/listing/:pubkey/:slug`), Merchant storefronts (`/merchant/:pubkey`), Merchant Studio with Quick Templates & live Pending/Approved/Rejected moderation status (`/sell`), Encrypted Order & Non-Custodial L1/eCash Settlement Workbench (`/orders`), NIP-17 Direct Messages (`/messages`), and 5-tab Admin & Agent Control Console (`/admin`).
- **Developer Tooling & Self-Hosting**:
  - Deterministic dev seeder (`scripts/seed-dev.ts`) generating 4 merchants, 12 approved + 2 pending listings, 25 pure-Node PNG Blossom plates, verified receipts, reviews, and replies.
  - Hardened systemd unit, Proxmox LXC + Cloudflare Tunnel deployment guide, and redeploy script (`deploy/`).
  - GitHub Actions CI (`ci.yml`), Dependabot, CODEOWNERS, PR/issue templates, and community governance files.
