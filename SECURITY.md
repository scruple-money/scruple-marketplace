# Security Policy

Scruple Marketplace coordinates peer-to-peer **Scruple (`XSL` / `℈`)** commerce over Nostr, enforces strict `kind: 1059` encrypted order/message isolation, mediates listing publication through pre-moderation, and exposes an administrative REST API and Streamable HTTP MCP control plane (`/mcp`). We treat every security report seriously and prioritize privacy, authentication, authorization, moderation-bypass, cryptographic, and XSS vulnerabilities.

---

## Reporting a Vulnerability

**Do NOT open a public GitHub issue, pull request, or discussion for any security vulnerability.**

Please report security vulnerabilities privately through **GitHub Security Advisories**:

1. Go to the **Security** tab of [`scruple-money/scruple-marketplace`](https://github.com/scruple-money/scruple-marketplace/security/advisories/new).
2. Click **"Report a vulnerability"** to open a private security advisory directly with the maintainers.

### What to Include in a Report

To help us reproduce, triage, and patch the issue promptly, please include:

- **Affected component(s):** e.g., Nostr relay / NIP-42 / `kind: 1059` isolation (`packages/relay/`), pre-moderation or FTS5 visibility (`packages/relay/`, `packages/server/src/og-meta.ts`), admin auth / NIP-98 / scoped API keys / `/mcp` (`packages/server/`), Blossom media server (`packages/blossom/`), Scruple L1 or SIP-0002 eCash validation (`packages/shared/`), or web client / Markdown rendering / NIP-59 unwrap (`packages/client/`).
- **Version & environment:** Commit hash or release tag, Node.js version, Scruple network (`mainnet`, `testnet`, `devnet`), and chain backend (`explorer`, `rpc`, `mock`).
- **Impact assessment:** What an attacker can achieve (e.g., bypassing listing pre-moderation, reading another user's `kind: 1059` gift wraps, escalating from a scoped agent API key to admin key minting, forging NIP-59 order steps, spoofing L1/eCash verification, stored XSS, or path traversal in Blossom).
- **Reproduction steps or PoC:** Minimal steps, WebSocket frames, HTTP/MCP requests, or test case demonstrating the vulnerability.

---

## Supported Versions

During the initial `0.1.x` series, security fixes are applied to the latest release and the `main` branch:

| Version | Supported |
| --- | --- |
| `0.1.x` (latest) / `main` | Yes |
| Older snapshots | No |

---

## Security Model Summary

Scruple Marketplace is designed around explicit, verifiable security boundaries (see [`docs/architecture.md`](docs/architecture.md)):

- **Strictly Non-Custodial (Zero Keys, Zero Escrow):** The server stores no user private keys, no Scruple wallets, no eCash mnemonics/notes, and no escrowed funds. All L1 (`xsl1p…`) and SIP-0002 eCash (`scashA…`) transfers settle directly between buyer and merchant wallets. Chain verification (`/api/chain/*`) is strictly read-only.
- **End-to-End Encrypted Orders & DMs (`NIP-59` / `NIP-17`):** Shipping addresses, project briefs, receive addresses, L1 txids, and `scashA…` bearer tokens live strictly inside NIP-44 encrypted NIP-59 gift wraps (`kind: 1059`). The relay refuses unauthenticated `kind: 1059` reads, strictly scopes authenticated `kind: 1059` queries and live fanout to `#p == authed_pubkey`, never indexes `kind: 1059` in SQLite FTS5, and excludes `kind: 1059` from all moderation/MCP endpoints. The client verifies outer Schnorr signatures, inner seal signatures, `rumor.pubkey === seal.pubkey` anti-impersonation binding, and canonical rumor hashes.
- **Strict Zero Auto-Posting Pre-Moderation:** With `listingsRequireApproval = true` (default), all new `kind: 30402` listings and all substantive edits enter `pending` and are excluded from public `REQ`, NIP-50 FTS5 search, live WebSocket fanout, and server-injected Open Graph `<meta>` tags until explicitly approved.
- **Zero-Password Nostr Admin Auth & Scoped Agent Keys (`smk_…`):**
  - Human admins authenticate via signed NIP-98 (`kind: 27235`) challenges and HMAC-SHA256 `HttpOnly; SameSite=Lax` cookies (`+ Secure` on HTTPS), constrained strictly to `ADMIN_PUBKEYS` / `ADMIN_NPUBS`.
  - Agent Bearer tokens (`smk_<64-hex>`) are stored strictly as SHA-256 hashes, compared in constant time, enforced per-scope (`moderation:read`, `moderation:write`, `merchants:manage`, `settings:manage`, `mcp:access`), and strictly blocked (`403`) from minting or revoking API keys.
  - Dev helpers (`POST /api/dev/mock-tx`, `POST /api/dev/claim-admin`) unconditionally return `403` in `NODE_ENV=production`.
  - Every moderation action is recorded in `moderation_log` with actor attribution (`admin` vs. `agent` key name).
- **Safe Client Rendering & Content-Addressed Media:** Listing/review/DM Markdown rendering produces safe React nodes with zero raw HTML injection and strict `http:`/`https:` URL filtering. Blossom uploads verify signed `kind: 24242` tokens, SHA-256 digests, MIME allowlists, size limits, and dynamic pubkey bans, writing strictly to SHA-256-sharded paths with path-traversal guards.

---

## Severity Classification

| Severity | Scope & Examples |
| --- | --- |
| **Critical** | Bypassing NIP-42/NIP-98/Bearer auth to gain admin control or mint API keys; reading another user's `kind: 1059` gift wraps; remote code execution; path traversal allowing arbitrary file read/write; bypassing `rumor.pubkey === seal.pubkey` to forge order steps or payment addresses. |
| **High** | Bypassing listing pre-moderation to auto-publish or leak unapproved content via `REQ`, FTS5, live fanout, or OG tags; escalating agent Bearer scopes; stored XSS in listings, stalls, reviews, or DMs; forging Scruple L1/eCash client-side verification checks. |
| **Medium** | Rate-limit bypass, Blossom MIME/size validation bypass, dynamic pubkey ban bypass, DoS against WebSocket/HTTP handlers, or audit-log attribution gaps. |
| **Low** | Minor metadata disclosure, non-exploitable UI rendering issues, or defense-in-depth hardening without direct security impact. |

---

## Response Expectations & Disclosure Process

- **Acknowledgment:** Within **48 hours** of receiving a report.
- **Initial triage & severity assessment:** Within **5 business days**.
- **Remediation & coordinated disclosure:**
  - For **Critical** and **High** vulnerabilities, we will develop a fix and regression test privately and coordinate a release before public disclosure.
  - Once a patched release is available, we will publish a GitHub Security Advisory crediting the reporter unless anonymity is requested.

---

## Safe Harbor

We welcome good-faith security research. If you test exclusively against your own local or isolated Scruple Marketplace instances, do not access third-party servers or user data, and report findings privately via GitHub Security Advisories, we consider your research authorized and will not pursue legal action.

---

## Operational Security Checklist for Self-Hosters

- Run with `NODE_ENV=production`, bind to `127.0.0.1`, and terminate TLS at a reverse proxy or Cloudflare Tunnel with `PUBLIC_URL=https://...` and `RELAY_PUBLIC_URL=wss://.../ws`.
- Always configure explicit `ADMIN_PUBKEYS` / `ADMIN_NPUBS` in production so `/admin` is locked to your Nostr identity.
- Mint least-privilege scoped `smk_…` keys per personal agent (e.g., grant `moderation:read` + `moderation:write` + `mcp:access`, omit `settings:manage` if not needed) and rotate/revoke keys immediately if an agent host is compromised.
- Store `/etc/scruple-marketplace/scruple-marketplace.env` as `0640` (`root:scruple-marketplace`), keep `SCRUPLE_RPC_URL` / `.cookie` internal-only if using local RPC mode, and back up SQLite (`sqlite3 .backup`) plus `BLOSSOM_STORAGE_DIR` regularly.
