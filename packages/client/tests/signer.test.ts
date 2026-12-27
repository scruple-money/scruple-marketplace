import { describe, expect, it } from 'vitest';
import { verifyEvent } from 'nostr-tools';
import { hasProtectedTag, NOSTR_KINDS } from '@scruple-marketplace/shared';
import {
  LocalKeySigner,
  signMarketplaceEvent,
  validateBunkerUriFormat,
} from '../src/lib/signer';

describe('LocalKeySigner & signer helpers', () => {
  it('generates a valid local keypair, exports nsec/hex, and roundtrips import', async () => {
    const generated = LocalKeySigner.generate();
    const pubkey = await generated.getPublicKey();
    const nsec = generated.exportSecretNsec();
    const hex = generated.exportSecretKeyHex();

    expect(pubkey).toMatch(/^[0-9a-f]{64}$/);
    expect(generated.mode).toBe('local');
    expect(generated.supportsNip44).toBe(true);
    expect(nsec).toMatch(/^nsec1[023456789acdefghjklmnpqrstuvwxyz]+$/);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);

    const fromNsec = LocalKeySigner.fromNsecOrHex(nsec!);
    expect(await fromNsec.getPublicKey()).toBe(pubkey);

    const fromHex = LocalKeySigner.fromNsecOrHex(hex);
    expect(await fromHex.getPublicKey()).toBe(pubkey);

    expect(() => LocalKeySigner.fromNsecOrHex('not-a-valid-key')).toThrow();
  });

  it('signs valid Schnorr Nostr events and respects requireNip70', async () => {
    const signer = LocalKeySigner.generate();
    const template = {
      kind: NOSTR_KINDS.LISTING,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['d', 'test-item']],
      content: 'Hello Scruple Marketplace',
    };

    const standard = await signMarketplaceEvent(signer, template, false);
    expect(verifyEvent(standard)).toBe(true);
    expect(hasProtectedTag(standard)).toBe(false);

    const protectedEv = await signMarketplaceEvent(signer, template, true);
    expect(verifyEvent(protectedEv)).toBe(true);
    expect(hasProtectedTag(protectedEv)).toBe(true);
  });

  it('performs full NIP-44 v2 encrypt/decrypt roundtrip between two LocalKeySigners', async () => {
    const alice = LocalKeySigner.generate();
    const bob = LocalKeySigner.generate();
    const alicePk = await alice.getPublicKey();
    const bobPk = await bob.getPublicKey();

    const secretMessage = JSON.stringify({
      orderId: 'ord-123',
      shipping: '42 Archival Way, Zurich',
      ecash: 'scashA_secret_bearer_token',
    });

    const ciphertext = await alice.nip44Encrypt(bobPk, secretMessage);
    expect(ciphertext).not.toContain('Archival Way');
    expect(ciphertext).not.toContain('scashA_secret_bearer_token');

    const decryptedByBob = await bob.nip44Decrypt(alicePk, ciphertext);
    expect(decryptedByBob).toBe(secretMessage);

    // Self-encryption roundtrip (used for NIP-59 self-copies)
    const selfCipher = await alice.nip44Encrypt(alicePk, secretMessage);
    expect(await alice.nip44Decrypt(alicePk, selfCipher)).toBe(secretMessage);
  });

  it('validates bunker:// URIs and NIP-05 handles strictly', () => {
    const validPubkey = 'a'.repeat(64);
    expect(
      validateBunkerUriFormat(`bunker://${validPubkey}?relay=wss://relay.example.com&secret=abc`)
        .ok,
    ).toBe(true);
    expect(validateBunkerUriFormat('alice@signer.example.com').ok).toBe(true);

    expect(validateBunkerUriFormat('').ok).toBe(false);
    expect(validateBunkerUriFormat(`bunker://short?relay=wss://r.example`).ok).toBe(false);
    expect(validateBunkerUriFormat(`bunker://${validPubkey}`).ok).toBe(false);
    expect(validateBunkerUriFormat('https://example.com').ok).toBe(false);
  });
});
