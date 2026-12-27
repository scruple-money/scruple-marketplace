## Summary

<!-- Describe what this PR changes and why. Reference any related issue(s). -->

Closes #

## Change Classification

- [ ] Bug fix (non-breaking)
- [ ] New feature / enhancement (non-breaking)
- [ ] **Breaking Nostr event schema, REST API, or MCP tool change**
- [ ] Security / privacy / moderation hardening
- [ ] UI / editorial styling (`packages/client/`)
- [ ] Documentation / deployment / CI

## Checklist

- [ ] `npm run typecheck` passes with zero errors across all 5 workspaces.
- [ ] `npm run build` succeeds (`shared`, `relay`, `blossom`, `server`, `client`).
- [ ] `npm test` passes, with new or updated tests covering the change.
- [ ] `@scruple-marketplace/shared` root exports remain 100% browser-safe (Node-only SQLite helpers live exclusively in `@scruple-marketplace/shared/db`).
- [ ] Non-custodial & privacy invariants preserved:
  - Server stores zero private keys, user wallets, or escrow funds.
  - `kind: 1059` gift wraps remain strictly `#p == authed_pubkey` isolated and excluded from FTS5, OG tags, and moderation endpoints.
  - `kind: 30403` completion receipts contain zero amounts, addresses, txids, or eCash tokens.
  - Pre-moderation gating prevents unapproved `kind: 30402` listings from leaking into public `REQ`, NIP-50 search, live fanout, or OG `<meta>` tags.
- [ ] No plaintext secrets (`smk_…` keys, `SESSION_SECRET`, `MODERATION_API_KEY`, `.cookie`, `nsec`) are logged or committed.
- [ ] [`CHANGELOG.md`](CHANGELOG.md) is updated under `[Unreleased]` for user-facing changes.
