# Scruple Marketplace — Architecture & Frozen Contracts

**Domain:** `marketplace.scruple.money`  
**Currency:** Scruple (`XSL` / `℈`, atomic unit: `grains`, `1 XSL = 100,000,000 grains`)  
**Payment Rails:** Non-custodial SIP-0002 Post-Quantum Federated eCash (`xsl-ecash`, unconditional `scashA...` bearer tokens, default mainnet mint `https://scruple.grownostr.org`) AND direct On-Chain Scruple Layer 1 (`xsl-l1`). To prevent address reuse, static `xsl_address` tags on public stalls (`kind: 30017`) and listings (`kind: 30402`) are strictly prohibited at both the shared validation layer and relay write gate; sellers supply a fresh per-order `paymentAddress` privately inside NIP-59 `order_accepted` when accepting an on-chain order.  
**Design Identity:** Follows the flagship `scruple.money` archival parchment editorial aesthetic (warm paper `#f3efe4`/`#faf7ef`, deep ink `#17140d`, terracotta rust `#a83a1e`, olive `#59613f`, gold `#a8863a`, 0px border radius, hairline borders, `Instrument Serif` + `Newsreader` + `JetBrains Mono` + `Noto Serif Display` for `℈`).

This document defines the **frozen contracts** shared across all packages and parallel implementation streams (`relay-blossom`, `server-ops`, `client-foundation`, `ui-marketplace`, `ui-commerce`).

---

## 1. Monorepo Package Layout

```text
scruple-marketplace/
├── docs/architecture.md
├── package.json              # npm workspaces ("packages/*"), internal deps use "*"
├── tsconfig.base.json
└── packages/
    ├── shared/               # @scruple-marketplace/shared (browser-safe `.`, Node-only `./db`)
    ├── relay/                # @scruple-marketplace/relay (NIP-01/09/11/42/50/59/70 WebSocket relay)
    ├── blossom/              # @scruple-marketplace/blossom (BUD-01/02/11/12 media server at /media/*)
    ├── server/               # @scruple-marketplace/server (HTTP API, L1 chain proxy, relay + blossom + SPA host)
    └── client/               # @scruple-marketplace/client (React 19 + Vite + TypeScript SPA)
```

**Critical Bundle Rule:**
- `@scruple-marketplace/shared` (root `.` export) is **100% browser-safe** and MUST NOT import `node:sqlite`, `node:fs`, or any runtime Node built-in.
- `@scruple-marketplace/shared/db` is **Node-only** (`node:sqlite` `DatabaseSync` + FTS5 helpers). Only `relay`, `blossom`, and `server` import from `@scruple-marketplace/shared/db`.

---

## 2. Relay Policy (`@scruple-marketplace/relay`)

Endpoint: WebSocket upgrade at `/ws` (and `/` when `Upgrade: websocket` is requested), plus NIP-11 relay metadata on HTTP `GET` when `Accept: application/nostr+json`.

### 2.1 Public Read Access (Zero Paywall)
- Unauthenticated `REQ` subscriptions are **freely permitted** for public marketplace kinds:
  - `0` (`METADATA` — merchant & buyer Nostr profiles)
  - `5` (`DELETION` — NIP-09 deletion events)
  - `30017` (`MERCHANT_STALL` — storefront metadata & policies)
  - `30402` (`LISTING` — NIP-99-compatible physical goods, digital products, and fixed services)
  - `30403` (`ORDER_RECEIPT` — privacy-preserving completion receipts)
  - `30404` (`REVIEW` — 1–5 star reviews and disputes)
  - `30405` (`REVIEW_REPLY` — merchant responses to reviews)
- Any client can browse, filter, search (NIP-50), and read reviews without signing in or paying admission.

### 2.2 Strict Private Gift-Wrap Isolation (`kind: 1059`)
- `kind: 1059` (NIP-59 gift-wrapped private order steps `kind: 1420` and private DMs `kind: 14`) MUST NEVER be returned to unauthenticated connections.
- Reading `kind: 1059` requires:
  1. Completed NIP-42 `AUTH` (`kind: 22242`) on the WebSocket connection (`authedPubkey` established).
  2. Strict recipient scoping: a `REQ` requesting `kind: 1059` (or an unfiltered `REQ` that would otherwise match `kind: 1059`) may **ONLY** return `kind: 1059` events whose `#p` tag contains `authedPubkey`.
  3. Unauthenticated `REQ` filters that omit `kinds` MUST automatically exclude `kind: 1059`.
  4. Authenticated `REQ` filters explicitly asking for `kinds: [1059]` with `#p` naming another pubkey (or omitting `#p`) MUST either reject with `CLOSED` (`restricted: kind 1059 requires #p matching authenticated pubkey`) or strictly intersect `#p` with `[authedPubkey]`. Rejecting unauthorized `#p` requests with `CLOSED` and `auth-required:` when unauthenticated is required so clients trigger NIP-42 auth cleanly.
  5. `kind: 1059` events are **NEVER** indexed into `events_fts`.

### 2.3 Write Policy (`EVENT`)
- **NIP-42 `AUTH` is required for ALL `EVENT` writes.** If unauthenticated, reject with `["OK", event.id, false, "auth-required: authenticate via NIP-42 before publishing"]`.
- **Standard events (`kind !== 1059`)**:
  - `event.pubkey` MUST strictly equal `authedPubkey` (cannot publish public events on behalf of another key).
  - Supported addressable kinds (`30017`, `30402`, `30403`, `30404`, `30405`) replace any older event with the same `(pubkey, kind, d_tag)` (tie-breaking on lexicographically lower `id` per NIP-01), updating both `events`, `event_tags`, and `events_fts`.
  - Replaceable kind (`0`) replaces older `kind: 0` for the same `pubkey`.
- **Gift wraps (`kind: 1059`)**:
  - Signed by an ephemeral one-time keypair per NIP-59 (`event.pubkey !== authedPubkey` is expected and REQUIRED to be accepted!).
  - Connection MUST still be NIP-42 authenticated (`authedPubkey` non-null) to prevent anonymous spam.
  - Event MUST carry at least one valid 64-hex `["p", recipientPubkey]` tag.
- **Optional Environment Controls**:
  - `REQUIRE_NIP70` (boolean, **default `false`**): when `true`, reject non-`1059` writes missing the NIP-70 `["-"]` protected tag. Defaulting to `false` allows standard Nostr clients to interoperate with public listings.
  - `WRITE_ALLOWLIST_PUBKEYS` (comma-separated hex/npub list, default empty = open): when non-empty, only listed `authedPubkey`s may publish `EVENT`s.
  - `BLOCKED_PUBKEYS` (comma-separated hex/npub list, default empty): unconditionally blocks `EVENT` writes (and `kind: 1059` writes) from listed `authedPubkey`s.
  - Per-pubkey write rate limiting (e.g., `RELAY_RATE_LIMIT_PER_MIN`, default `60` events/minute per `authedPubkey`, burst configurable).

### 2.4 NIP-50 Search (`events_fts`), NIP-09 Deletions & NIP-11 Metadata
- **NIP-50 `search`**: Filter `{ search: "randomx hardware", kinds: [30402] }` queries SQLite FTS5 `events_fts` via `buildFts5Query()` + `searchEventsFts()` from `@scruple-marketplace/shared/db` and intersects results with the remaining filter predicates (`kinds`, `authors`, `#t`, `#category`, etc.).
- **NIP-09 Deletions (`kind: 5`)**: Author (`event.pubkey`) may delete their own events via `["e", targetEventId]` and/or addressable coordinates via `["a", "<kind>:<pubkey>:<d_tag>"]`. Deleted IDs are recorded in `deleted_events`, removed from `events`, `event_tags`, and `events_fts`, and refused if re-submitted.
- **NIP-11 Relay Information Document**: Returned on HTTP `GET /` or `GET /ws` when `Accept: application/nostr+json`:
  - `supported_nips: [1, 9, 11, 42, 50, 59, 70, 99]`
  - `limitation`: `{ auth_required: false, payment_required: false, restricted_writes: true, max_message_length: ... }`

---

## 3. Blossom Media Server (`@scruple-marketplace/blossom`)

Mounted at `/media` (configurable via `BLOSSOM_MOUNT_PATH`, default `/media`). Implements **BUD-01, BUD-02, BUD-11, and BUD-12** for listing photos and merchant stall avatars/banners.

- **Public Reads (`GET /media/<sha256>[.<ext>]`, `HEAD /media/<sha256>[.<ext>]`, `GET /media/list/<pubkey>`)**: Open to all browsers with proper `Content-Type`, `Content-Length`, `Cache-Control: public, max-age=31536000, immutable`, `ETag`, and CORS headers.
- **Authenticated Uploads (`PUT /media/upload`, `HEAD /media/upload`)**:
  - Requires a valid signed Nostr `kind: 24242` Blossom authorization header (`Authorization: Nostr <base64(event)>`) with `["t", "upload"]`, unexpired `["expiration", ...]`, and matching `["x", sha256]` (if provided).
  - Open to **any** signed Nostr pubkey unless listed in `BLOCKED_PUBKEYS` (or excluded by `WRITE_ALLOWLIST_PUBKEYS` if configured).
  - Enforces `BLOSSOM_MAX_UPLOAD_BYTES` (default `10 * 1024 * 1024` = 10 MiB) and image/media MIME allowlist (`image/jpeg`, `image/png`, `image/webp`, `image/gif`, `image/avif`, optional `video/mp4`, `video/webm`).
  - Stores blob metadata in SQLite `blossom_blobs` and raw bytes on disk keyed by lowercase 64-hex SHA-256.
  - Returns BUD-02 Blob Descriptor JSON: `{ url, sha256, size, type, uploaded }`.
- **Authenticated Deletes (`DELETE /media/<sha256>`)**:
  - Requires signed `kind: 24242` with `["t", "delete"]` and `["x", sha256]`. Only the uploading pubkey (or configured `ADMIN_PUBKEYS`) may delete.

---

## 4. Non-Custodial HTTP API (`@scruple-marketplace/server`)

All endpoints return JSON (`Content-Type: application/json; charset=utf-8`), CORS headers, and structured `ApiError` (`{ error, message, details? }`) on failure. The server holds **zero private keys, zero user funds, and zero escrow state**.

### `GET /api/config` → `AppConfigResponse`
```ts
{
  relayUrl: string;              // e.g. "wss://marketplace.scruple.money/ws" or "ws://localhost:3001/ws"
  blossomUrl: string;            // e.g. "/media" or "https://marketplace.scruple.money/media"
  blossomUploadMaxBytes: number; // default 10_485_760 (10 MiB)
  scrupleNetwork: 'mainnet' | 'testnet' | 'devnet';
  defaultEcashMints: string[];   // default ["https://scruple.grownostr.org"]
  explorerUrl: string;           // e.g. "https://explorer.scruple.money"
  profileRelays: string[];       // DEFAULT_PROFILE_RELAYS
  categories: MarketplaceCategory[];
  devMode: boolean;              // true when NODE_ENV !== 'production' or MARKETPLACE_DEV_MODE=true
  requireNip70?: boolean;        // default false
  grainsPerXsl?: number;         // 100_000_000
  dustFloorGrains?: number;      // 5_000
}
```

### `GET /api/health` → `HealthResponse`
```ts
{
  ok: boolean;
  version?: string;
  uptimeSec?: number;
  scrupleNetwork: 'mainnet' | 'testnet' | 'devnet';
  relay: { connectedClients?: number; storedEvents: number; activeListings: number };
  blossom: { enabled: boolean; blobCount: number };
  chain: { explorerUrl: string; reachable: boolean; height?: number; mempoolLen?: number; error?: string };
}
```

### `GET /api/chain/tx/:txid` → `ChainTxVerificationResponse`
Read-only proxy querying `explorer.scruple.money/api/tx/:txid` (or optional Scruple L1 JSON-RPC if `SCRUPLE_RPC_URL` is configured). Validates `txid` is 64-hex (400 if malformed), caches briefly (e.g. 5–10s for mempool / 60s for confirmed) to protect upstream explorer, and returns:
```ts
{
  found: boolean;
  txid: string;
  confirmations: number;
  inMempool: boolean;
  doubleSpendDetected: boolean;
  blockHeight: number | null;
  outputs: Array<{
    address: string | null; // Bech32m formatted for configured scrupleNetwork if derivable
    addrHash: string;       // 64-char lowercase hex
    amountGrains: number;
  }>;
}
```

### `GET /api/chain/address/:address` → `ChainAddressCheckResponse` (Optional Read-Only Helper)
Validates a Scruple Bech32m/legacy address via `validateScrupleAddress()` and optionally proxies read-only balance/recent outputs from `explorer.scruple.money/api/address/:address`:
```ts
{
  valid: boolean;
  address: string;
  addrHash: string | null;
  network: 'mainnet' | 'testnet' | 'devnet' | null;
  balanceGrains?: number;
  receivedGrains?: number;
  txCount?: number;
  recentTxs?: Array<{ txid: string; confirmations: number; inMempool: boolean; amountGrains: number; blockHeight: number | null }>;
}
```

---

## 5. Nostr Event Kinds & Schemas (`@scruple-marketplace/shared`)

| Kind | Constant | Addressable / Scope | Visibility | Purpose |
|---|---|---|---|---|
| `0` | `NOSTR_KINDS.METADATA` | Replaceable | Public | User / merchant profile metadata |
| `5` | `NOSTR_KINDS.DELETION` | Regular | Public | NIP-09 deletion of events (`e` and `a` tags) |
| `13` | `NOSTR_KINDS.SEAL` | NIP-59 | Encrypted | Encrypted seal wrapping inner rumor (`kind: 1420` / `14`) |
| `14` | `NOSTR_KINDS.PRIVATE_DM` | NIP-17 | Encrypted | Private direct messages inside NIP-59 |
| `1059` | `NOSTR_KINDS.GIFT_WRAP` | NIP-59 | **Private (`p == authed_pubkey`)** | Outer ephemeral-key gift wrap |
| `1420` | `NOSTR_KINDS.ORDER_STEP` | Inner Rumor | **Private (inside 1059)** | Structured order negotiation, payment & fulfillment steps |
| `22242` | `NOSTR_KINDS.AUTH` | Ephemeral | Auth | NIP-42 relay client authentication |
| `24242` | `NOSTR_KINDS.BLOSSOM_AUTH` | Ephemeral | Auth | BUD-11 Blossom media upload/delete authorization |
| `30017` | `NOSTR_KINDS.MERCHANT_STALL` | Addressable (`d`) | Public | Merchant storefront profile, policies & default rails |
| `30402` | `NOSTR_KINDS.LISTING` | Addressable (`d`) | Public | NIP-99-compatible physical goods, digital & service listings |
| `30403` | `NOSTR_KINDS.ORDER_RECEIPT` | Addressable (`d`) | Public | Privacy-preserving order completion receipt (**NO amounts/txids!**) |
| `30404` | `NOSTR_KINDS.REVIEW` | Addressable (`d`) | Public | 1–5 star buyer review or dispute |
| `30405` | `NOSTR_KINDS.REVIEW_REPLY` | Addressable (`d`) | Public | Merchant public reply to a review |

### 5.1 Merchant Stall (`kind: 30017`)
- `d`: stall slug (default `"default"`)
- `name`: storefront name (2–100 chars)
- `summary`: short tagline (<= 240 chars)
- `banner`, `avatar`: Blossom `/media/...` or `https://` image URLs
- `location`, `shipping_origin`, `shipping_policy`, `return_policy`, `response_time`, `website`
- `rail`: repeatable `"xsl-ecash"` and/or `"xsl-l1"` (defaults to both when omitted; unsupported rails rejected)
- `xsl_address`: **forbidden** on public stalls to prevent address reuse (sellers provide a fresh per-order address privately inside `order_accepted`)
- `ecash_mint`: repeatable preferred SIP-0002 mint URL(s) (`https://...`)
- `content`: Markdown storefront description (parser also supports NIP-15 JSON fallback)

### 5.2 Marketplace Listing (`kind: 30402`, NIP-99 Compatible)
- `d`: URL-safe slug (`^[a-z0-9][a-z0-9_-]{0,95}$`) → coordinate `30402:<pubkey>:<slug>`
- `title`: listing title (3–140 chars)
- `summary`: concise summary (<= 280 chars)
- `published_at`: unix timestamp (seconds)
- `type`: `"physical" | "digital" | "service"`
- `category`: one of 30 `MARKETPLACE_CATEGORIES` slugs (15 physical + 15 digital/service; all 12 legacy slugs preserved):
  - Physical (`group: 'physical'`): `hardware-electronics`, `apparel-merch`, `art-collectibles`, `books-print`, `home-goods`, `food-coffee-tea`, `health-wellness`, `outdoors-sports`, `tools-diy`, `music-audio`, `games-toys`, `jewelry-watches`, `crafts-handmade`, `automotive-parts`, `physical-other`
  - Digital & Services (`group: 'digital-service'`): `code-review-audit`, `web-app-builds`, `ai-automation`, `design-media`, `writing-editing`, `marketing-growth`, `consulting-ops`, `tutoring-coaching`, `audio-music-production`, `data-research`, `business-finance`, `gaming-digital`, `software-templates`, `digital-downloads`, `service-other`
- `price`: `["price", "<decimalXsl>", "XSL"]` (NIP-99 interop)
- `price_grains`: `["price_grains", "<exactIntegerGrains>"]` (authoritative exact integer grains!)
- `rail`: repeatable `"xsl-ecash"` and/or `"xsl-l1"` (defaults to both when omitted; unsupported rails rejected)
- `xsl_address`: **forbidden** on public listings to prevent address reuse (sellers provide a fresh per-order address privately inside `order_accepted`)
- `status`: `"active" | "paused" | "sold"`
- `stock`: non-negative integer (omit for unlimited digital/service)
- `condition`: `"new" | "like-new" | "used" | "handmade"` (physical goods)
- `location`, `turnaround`, `requirements`, `stall`
- `image`: repeatable image URL (max 12)
- `shipping`: repeatable `["shipping", zoneId, name, priceGrains, "region1,region2", eta]`
- `deliverable`: repeatable deliverable line (digital/services)
- `spec`: repeatable `["spec", label, value]`
- `ecash_mint`: repeatable preferred mint URL override (`https://...`)
- `t`: repeatable lowercase search tag (max 20)
- `content`: Markdown full listing description

### 5.3 Privacy-Preserving Order Receipt (`kind: 30403`)
**Strict Privacy Invariant:** `kind: 30403` MUST NEVER contain grain amounts, XSL prices, shipping details, Scruple addresses, L1 txids, or eCash tokens.
- `d`: `orderId`
- `p`: counterparty pubkey (hex)
- `a`: listing coordinate (`30402:<merchantPubkey>:<slug>`)
- `role`: `"buyer" | "seller"`
- `outcome`: `"completed"`
- `content`: `""`

An order is counted as **mutually verified** by `computeVerifiedOrderSet()` ONLY when BOTH the buyer and the listing's merchant publish matching `kind: 30403` receipts for the same `orderId` and `listingAddress`, cross-referencing each other's pubkey (`buyer !== merchant`).

### 5.4 Review (`kind: 30404`) & Review Reply (`kind: 30405`)
- `kind: 30404` tags: `d` (`reviewId`, defaults to `orderId`), `p` (`merchantPubkey`), optional `a` (`listingAddress`), optional `order` (`orderId`), `rating` (`"1"`–`"5"`), `sentiment` (`"positive" | "neutral" | "negative"`), `kind_type` (`"review" | "dispute"`), repeatable `t` (curated tags from `REVIEW_TAGS`), `content` (review text).
- `kind: 30405` tags: `d` (`reviewEventId`), `e` (`reviewEventId`), `p` (`reviewerPubkey`), optional `a` (`listingAddress`), `content` (merchant reply).
- Self-reviews (`review.pubkey === review.merchantPubkey`) are strictly excluded by `computeMerchantReputation()` and `computeListingReputation()`.

### 5.5 Private Encrypted Order Protocol (`kind: 1420` inside NIP-59 `kind: 1059`)
All sensitive commerce details — shipping addresses, project briefs, per-order fresh Scruple on-chain receiving addresses (`paymentAddress`), L1 transaction proofs (`txid`), preferred eCash mint URLs, SIP-0002 `scashA...` bearer tokens, tracking numbers, and private negotiation notes — travel **exclusively** inside NIP-59 gift-wrapped `kind: 1420` rumors sent to **both** the counterparty AND a self-copy wrapped to the sender's own pubkey so the sender's order timeline hydrates seamlessly across devices. Order steps support both `rail: "xsl-ecash"` (requiring an unconditional bearer `scashA...` token on `payment_sent`) and `rail: "xsl-l1"` (requiring the seller to provide a fresh per-order `paymentAddress` on `order_accepted`, and the buyer to supply a 64-hex `txid` on `payment_sent`).

Order step types (`OrderStepPayload`) and deterministic transitions (`reduceOrderTimeline`):
```text
requested ──(merchant: order_accepted)──▶ accepted ──(buyer: payment_sent)──▶ payment_sent
   │  │                                      │  │                                 │    │
   │  └─(merchant: order_declined)─▶ declined │  └─(merchant: payment_confirmed)──┼────▼
   └────(buyer: order_cancelled)──▶ cancelled ┘                                   │ payment_confirmed
         (either: order_cancelled while accepted)                                 │    │
                                                                                  ▼    ▼
                                                                  (merchant: order_fulfilled)
                                                                                  │
                                                                                  ▼
                                                                              fulfilled
                                                                                  │
                                                                    (buyer: order_completed)
                                                                                  │
                                                                                  ▼
                                                                              completed
```
- `order_note` may be sent by either buyer or merchant in any state without changing `status`.
- `order_created` fixes `buyerPubkey = senderPubkey`, `merchantPubkey = listing.pubkey` (self-orders rejected), and validates exact integer math: `totalGrains === unitPriceGrains * quantity + shippingGrains`.
- When `payment_sent` carries a `scashA...` token on `xsl-ecash`, `reduceOrderTimeline` validates the BLAKE3 checksum and attaches a non-secret `DecodedScashSummary` (`fedId`, `gatewayUrl`, `memo`, `noteCount`, `totalAmountGrains`, `hasLockedNotes`, `isBearer`).

---

## 6. SQLite Database Schema (`@scruple-marketplace/shared/db`)

`openDatabase(dbPath)` opens Node's built-in `node:sqlite` (`DatabaseSync`) with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, and runs idempotent migrations creating:
- `events` (indexed by `created_at`, `kind`, `pubkey`, and addressable `(pubkey, kind, d_tag)`)
- `event_tags` (indexed by `(tag_name, tag_value, event_id)` and `event_id` with `ON DELETE CASCADE`)
- `events_fts` (FTS5 virtual table with `unicode61 remove_diacritics 2` over `title`, `summary`, `tags_text`, `content` for public searchable kinds only — NEVER `kind: 1059`)
- `deleted_events` (NIP-09 tombstones)
- `blossom_blobs` (BUD-01/02 blob metadata indexed by `sha256` and `(pubkey, uploaded_at)`)
- `kv_meta` (relay/server key-value metadata, including `moderation_policy`)
- `moderation_log` (immutable admin & AI agent audit log indexed by `(created_at DESC, id ASC)` and `(target_type, target_id, created_at DESC)`)
- `blocked_pubkeys` (dynamically banned pubkeys checked live by both relay and Blossom)
- `api_keys` (SHA-256 hashed scoped API keys for personal moderation agents, REST automation, and MCP)

---

## 7. Pre-Moderation, Admin REST API & MCP Agent Contracts

All marketplace listing publications follow a **strict zero auto-posting** model: no listing becomes visible to public readers, NIP-50 search, or live WebSocket subscribers until explicitly approved by a marketplace admin or an authorized moderation agent (via REST API or MCP).

### 7.1 Pre-Moderation Enforcement (`@scruple-marketplace/relay` & `@scruple-marketplace/shared`)

- **Moderation Statuses (`MODERATION_STATUSES`)**: `'pending' | 'approved' | 'rejected' | 'removed'`.
- **Policy (`ModerationPolicy`, persisted in `kv_meta` key `'moderation_policy'`)**:
  - `listingsRequireApproval`: default **`true`** (strict zero auto-posting for `kind: 30402`).
  - `stallsRequireApproval`: default `false` (configurable live via admin settings/API/MCP).
  - `reviewsRequireApproval`: default `false` (configurable live via admin settings/API/MCP).
  - Non-moderated protocol kinds (`0`, `5`, `1059`, `30403`) always store as `'approved'`.
- **Safe Merchant Status-Downgrade Exception**:
  - When `listingsRequireApproval === true`, updating an existing `approved` `kind: 30402` listing stays `'approved'` **ONLY** if the incoming event keeps `content` and every substantive listing tag (`d`, `title`, `summary`, `price_grains`, `price`, `image`, `rail`, `shipping`, `deliverable`, `xsl_address`, `ecash_mint`, `category`, `type`, `spec`, `requirements`, `location`, `condition`, `turnaround`, `t`, `stall`, etc.) strictly identical and **only** transitions `status` to `'paused'` or `'sold'`.
  - All new listings, all re-activations to `'active'`, and all substantive edits enter `'pending'` and purge any superseded entry from `events_fts`.
- **Relay Wire Behavior (`EVENT` & `REQ`)**:
  - Pending submissions return `["OK", event.id, true, "pending-review: submitted and awaiting admin approval"]` and are **never** broadcast to public WebSocket subscribers.
  - All public `REQ` SQL queries (`compileFilterToSql`) and NIP-50 FTS5 queries strictly enforce `e.moderation_status = 'approved'`.
  - `events_fts` indexes **only** `approved` public searchable events (never `pending`, `rejected`, `removed`, or `kind: 1059`).
  - `countActiveListings()` counts **only** `approved` active listings.
  - Upon approval via `eventStore.setModerationStatus(eventId, 'approved', ...)`, the event is atomically indexed in `events_fts` and broadcast live to matching public WebSocket subscribers via `relay.publishApprovedEvent(event)`.
- **Dynamic Pubkey Blocking & Privacy Invariant**:
  - Both `NostrRelay.handleEvent` and Blossom upload preflight/PUT (`@scruple-marketplace/blossom`) live-check SQLite `blocked_pubkeys` (`isPubkeyBlockedInDb`) in addition to static `BLOCKED_PUBKEYS`.
  - Private `kind: 1059` gift wraps are **strictly excluded** from `listModerationQueue`, `getEventWithModeration`, `setModerationStatus`, `getAuthorSubmissions`, `removeEventsByPubkey`, and `countByModerationStatus`.

### 7.2 SQLite Moderation Schema (`@scruple-marketplace/shared/db`)

- `events` columns (added idempotently via `PRAGMA table_info(events)` in `runMigrations(db)`):
  - `moderation_status TEXT NOT NULL DEFAULT 'approved'`
  - `moderated_by TEXT`
  - `moderated_at INTEGER`
  - `moderation_reason TEXT NOT NULL DEFAULT ''`
  - Index: `idx_events_moderation ON events(moderation_status, kind, created_at DESC)`
- `moderation_log(id, target_type, target_id, action, actor_type, actor_id, reason, previous_status, new_status, metadata_json, created_at)`
- `blocked_pubkeys(pubkey, reason, blocked_by, created_at)`
- `api_keys(id, name, key_prefix, key_hash, scopes_json, created_by, created_at, last_used_at, revoked_at)`
- Exported helpers: `getModerationPolicy`, `setModerationPolicy`, `isPubkeyBlockedInDb`, `upsertBlockedPubkey`, `removeBlockedPubkey`, `listBlockedPubkeys`, `appendModerationLog`, `listModerationLog`.

### 7.3 Blossom Admin Controls (`@scruple-marketplace/blossom`)

- `BlossomModule.listAllBlobs({ pubkey?, limit?, offset? })`: returns `BlossomBlobAdminDTO[]` across all uploaders (or filtered by hex/npub) for media inspection.
- `BlossomModule.adminDeleteBlob(sha256)`: atomically removes both the `blossom_blobs` SQLite row and the sharded file on disk.
- Live-checks `isPubkeyBlockedInDb(db, pubkey)` on `HEAD /media/upload` and `PUT /media/upload`.

### 7.4 Admin REST API & Scoped API Keys (`@scruple-marketplace/server`)

- **Authentication**:
  - Human admins (configured via `ADMIN_PUBKEYS`): NIP-98 HTTP Auth (`Authorization: Nostr <base64(kind:27235)>`) proving control of an allowlisted admin pubkey (full admin scopes).
  - Personal AI agents & automation: `Authorization: Bearer <api_key>` verified against SHA-256 `api_keys.key_hash` (non-revoked), enforcing fine-grained `API_KEY_SCOPES`:
    - `moderation:read` — read queue, items, stats, merchants, blobs, audit log
    - `moderation:write` — approve, reject, remove, restore queued/published events
    - `merchants:manage` — ban/unban pubkeys, bulk-remove merchant events, delete Blossom blobs
    - `settings:manage` — update `ModerationPolicy`, create/revoke API keys
    - `mcp:access` — access `/mcp` Model Context Protocol endpoint
- **Merchant Self-Status Endpoint (NIP-98 authenticated as merchant)**:
  - `GET /api/merchant/submissions` → `MerchantSubmissionDTO[]` (shows merchant's own pending/approved/rejected/removed listings & stalls with rejection reasons).
- **Admin Endpoints (`/api/admin/*`)**:
  - `GET /api/admin/session` → `AdminSessionDTO`
  - `GET /api/admin/stats` → `AdminStatsDTO`
  - `GET /api/admin/queue` (`?status=&kinds=&pubkey=&search=&limit=&offset=`) → `{ items: ModerationQueueItemDTO[]; total: number }`
  - `GET /api/admin/events/:eventId` → `ModerationQueueItemDTO`
  - `POST /api/admin/events/:eventId/approve` / `reject` / `remove` / `restore` (`{ reason? }`) → updates moderation status, logs to `moderation_log`, and broadcasts live on approve/restore
  - `GET /api/admin/merchants` → `AdminMerchantSummaryDTO[]`
  - `GET /api/admin/blocked-pubkeys`, `POST /api/admin/blocked-pubkeys`, `DELETE /api/admin/blocked-pubkeys/:pubkey` → `BlockedPubkeyDTO`
  - `GET /api/admin/blobs`, `DELETE /api/admin/blobs/:sha256` → `BlossomBlobAdminDTO[]` / blob takedown
  - `GET /api/admin/policy`, `PATCH /api/admin/policy` → `ModerationPolicy`
  - `GET /api/admin/audit-log` → `ModerationAuditEntryDTO[]`
  - `GET /api/admin/api-keys`, `POST /api/admin/api-keys`, `DELETE /api/admin/api-keys/:id` → `ApiKeyRecordDTO[]` / `CreatedApiKeyDTO` (plaintext `token` shown once)
- **`GET /api/config` extensions**:
  - `moderationPolicy?: ModerationPolicy`
  - `mcpEndpoint?: string` (default `"/mcp"`)
  - `adminConfigured?: boolean`

### 7.5 MCP Server Contract (`/mcp`)

Exposes a Streamable HTTP JSON-RPC **Model Context Protocol (MCP)** server at `/mcp` (advertised via `AppConfigResponse.mcpEndpoint`) for personal AI moderation agents:
- **Authentication**: `Authorization: Bearer <api_key>` requiring the `mcp:access` scope plus the corresponding action scope (`moderation:read`, `moderation:write`, `merchants:manage`, `settings:manage`), or NIP-98 admin auth.
- **Auditability**: Every mutating tool invocation records `actor_type = 'mcp'` and the API key ID/name in `moderation_log`.
- **Core Moderation Tools**:
  - Read-only (`moderation:read`): `get_marketplace_stats`, `list_moderation_queue`, `get_submission_detail`, `list_merchants`, `list_blocked_pubkeys`, `list_media_blobs`, `get_audit_log`, `get_moderation_policy`
  - Decision tools (`moderation:write`): `approve_event`, `reject_event`, `remove_event`, `restore_event`
  - Enforcement tools (`merchants:manage`): `ban_pubkey`, `unban_pubkey`, `delete_media_blob`
  - Policy tools (`settings:manage`): `update_moderation_policy`
- **Strict Privacy Boundary**: MCP tools NEVER expose `kind: 1059` gift wraps, private order payloads (`kind: 1420`), or non-custodial user credentials.
