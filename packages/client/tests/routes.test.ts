import { describe, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
import {
  adminPath,
  browsePath,
  listingPath,
  merchantPath,
  messagesPath,
  ordersPath,
  parseRoute,
  sellPath,
} from '../src/lib/routes';

describe('Client route parser & path helpers', () => {
  const pk = 'ab'.repeat(32);
  const npub = nip19.npubEncode(pk);

  it('parses browse query parameters cleanly', () => {
    expect(
      parseRoute('/', '?q=hardware&category=hardware-electronics&type=physical&tag=Retro'),
    ).toEqual({
      name: 'browse',
      query: 'hardware',
      category: 'hardware-electronics',
      type: 'physical',
      tag: 'retro',
    });
    expect(browsePath({ query: 'audit', type: 'service', tag: 'Rust' })).toBe(
      '/?q=audit&type=service&tag=rust',
    );
  });

  it('normalizes both hex and npub in listing, merchant, and messages routes', () => {
    expect(parseRoute(listingPath(pk, 'cold-signer'))).toEqual({
      name: 'listing',
      pubkey: pk,
      slug: 'cold-signer',
    });
    expect(parseRoute(`/listing/${npub}/Cold-Signer`)).toEqual({
      name: 'listing',
      pubkey: pk,
      slug: 'cold-signer',
    });
    expect(parseRoute(merchantPath(npub))).toEqual({
      name: 'merchant',
      pubkey: pk,
    });
    expect(parseRoute(messagesPath(npub))).toEqual({
      name: 'messages',
      peerPubkey: pk,
    });
  });

  it('parses sell, orders, admin, and 404 fallback routes', () => {
    expect(parseRoute(sellPath())).toEqual({ name: 'sell' });
    expect(parseRoute(adminPath())).toEqual({ name: 'admin' });
    expect(parseRoute('/admin/')).toEqual({ name: 'admin' });
    expect(parseRoute('/admin/extra')).toEqual({ name: 'not_found', path: '/admin/extra' });
    expect(parseRoute(ordersPath())).toEqual({ name: 'orders' });
    expect(parseRoute(ordersPath('ord-42'))).toEqual({ name: 'orders', orderId: 'ord-42' });
    expect(parseRoute('/messages')).toEqual({ name: 'messages' });
    expect(parseRoute('/unknown/route')).toEqual({ name: 'not_found', path: '/unknown/route' });
  });
});
