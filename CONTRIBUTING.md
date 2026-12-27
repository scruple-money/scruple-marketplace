# Contributing to Scruple Marketplace

Thank you for your interest in contributing to **Scruple Marketplace** — the open-source, strictly non-custodial Nostr marketplace for **Scruple (`XSL` / `℈`)** over Layer 1 and SIP-0002 eCash.

Because Scruple Marketplace enforces cryptographic Nostr identity verification, strict `kind: 1059` encrypted order/DM isolation, pre-moderation controls, scoped AI agent MCP tooling, and client-side Scruple address & eCash token validation, contributions follow clear testing, typing, and security standards.

---

## Prerequisites

- **Node.js & npm:** Node.js `>= 22.13` (tested on `22`, `24`, and `26`, using built-in `node:sqlite`) and `npm >= 10`.
- **No native C++ toolchain required:** SQLite uses Node's built-in `node:sqlite` (`DatabaseSync` in WAL mode with FTS5).

---

## Repository Layout

| Path | Responsibility |
| --- | --- |
| [`packages/shared/`](packages/shared/) | Browser-safe Nostr schemas (`30017`, `30402–30405`, `1420`), BIP-350 Bech32m L1 codec, SIP-0002 `scashA…` BLAKE3 codec, order state machine reducer, reputation & search engines, moderation DTOs, and Node-only `./db` SQLite migrations + FTS5 helpers |
| [`packages/relay/`](packages/relay/) | Public-read / NIP-42-write Nostr WebSocket relay with pre-moderation gating, strict `kind: 1059` `#p == authed_pubkey` isolation, NIP-50 FTS5 search, NIP-09 deletions, NIP-11 metadata, and live pubkey ban enforcement |
| [`packages/blossom/`](packages/blossom/) | BUD-01 / BUD-02 / BUD-06 / BUD-11 / BUD-12 content-addressed media server (`/media/*`) with signed `kind: 24242` uploads/deletes, HTTP Range streaming, and admin blob takedown |
| [`packages/server/`](packages/server/) | Unified HTTP + WS entrypoint: read-only L1 chain verifier (`/api/chain/*`), NIP-98 & cookie sessions (`/api/auth/*`), scoped Bearer agent keys (`smk_…`), Admin REST API (`/api/admin/*`), native Streamable HTTP MCP (`POST /mcp`), and SPA host with dynamic OG `<meta>` injection |
| [`packages/client/`](packages/client/) | React 19 + Vite + TypeScript SPA following the `scruple.money` / `talk.scruple.money` editorial design language (Light & Dark themes), NIP-07 / NIP-46 `bunker://` / local session signer, `/sell`, `/orders`, `/messages`, and `/admin` |
| [`scripts/seed-dev.ts`](scripts/seed-dev.ts) | Deterministic local dev seeder (merchants, 12 approved + 2 pending listings, pure-Node PNG Blossom plates, verified receipts & reviews) |
| [`docs/architecture.md`](docs/architecture.md) | Frozen protocol, relay policy, moderation, API, and SQLite schema specification |
| [`deploy/`](deploy/) | Proxmox LXC + systemd + Cloudflare Tunnel deployment guide and scripts |

---

## Local Development Workflow

```bash
# 1. Install dependencies
npm ci

# 2. Configure local environment
cp .env.example .env

# 3. Build backend workspaces and seed demo data
npm run build:backend
npm run seed

# 4. Run unified server (:3001) and Vite client (:5173) in two terminals
npm run dev:server
npm run dev:client
```

For offline L1 transaction verification testing without hitting `explorer.scruple.money`, set `SCRUPLE_CHAIN_BACKEND=mock` in `.env`.

---

## Local Verification Gate (Required Before Opening a PR)

Run the exact checks enforced by GitHub Actions CI before pushing your branch:

```bash
# 1. Runtime dependency security audit
npm audit --omit=dev --audit-level=high

# 2. Full backend + client production build
npm run build

# 3. Strict TypeScript typechecking across all 5 workspaces
npm run typecheck

# 4. Full unit & integration test suites across all 5 workspaces
npm test

# 5. Browser-safety check (packages/shared root barrel must have zero Node built-ins)
node -e "import('node:fs').then(({ readFileSync }) => { const src = readFileSync('packages/shared/dist/index.js', 'utf8'); if (/node:/.test(src)) { console.error('Node built-in leaked into browser barrel'); process.exit(1); } })"
```

---

## Pull Request Guidelines

1. **Discuss large changes first:** Open a GitHub issue before starting major architectural, protocol, or schema changes. **Never** open public issues for security vulnerabilities — follow [`SECURITY.md`](SECURITY.md).
2. **Keep PRs focused and atomic:** One logical change per PR; avoid mixing unrelated formatting edits with feature or security fixes.
3. **Add tests:**
   - Bug fixes must include a regression test that fails before the fix and passes after.
   - Changes touching NIP-42 auth, `kind: 1059` isolation, pre-moderation gating, NIP-98/Bearer scopes, `/mcp` tools, Blossom auth, or Scruple L1/eCash codecs must include negative/edge-case test coverage.
4. **Preserve non-custodial & privacy invariants:**
   - The server must **never** hold user private keys, Scruple wallets, eCash seeds/tokens, or escrow funds.
   - `kind: 1059` gift wraps must **never** leak to unauthenticated clients, unauthorized `#p` recipients, FTS5 search, OG tags, or moderation/MCP endpoints.
   - `kind: 30403` completion receipts must **never** contain amounts, Scruple addresses, txids, or eCash tokens.
   - `kind: 30402` listings must **never** auto-post when `listingsRequireApproval` is enabled, and unapproved events must never appear in public `REQ`, NIP-50 search, live fanout, or OG `<meta>` tags.
   - Never log plaintext `smk_…` tokens, `SESSION_SECRET`, `MODERATION_API_KEY`, `.cookie` tokens, or user `nsec` keys.
   - Never commit `.env`, SQLite `.sqlite` files, Blossom blobs under `data/`, or machine-specific paths.
5. **Maintain browser-safe separation:** Keep `@scruple-marketplace/shared` root exports 100% browser-safe; Node-only `node:sqlite` code belongs exclusively in `@scruple-marketplace/shared/db`.
6. **Update documentation:** Keep [`README.md`](README.md), [`docs/architecture.md`](docs/architecture.md), and [`CHANGELOG.md`](CHANGELOG.md) (`[Unreleased]`) aligned with user-facing, protocol, or API changes.
7. **Commit messages:** Use clear, imperative subjects (e.g., `fix(relay): reject unapproved listings from NIP-50 search`, `feat(mcp): add merchant filter to queue tool`).

---

## Code of Conduct

All contributors and community members are expected to uphold our [Code of Conduct](CODE_OF_CONDUCT.md).
